import {
  PAY_APP_LABELS,
  POOL_MODE_LABELS,
  csvCell,
  dayLabel,
  formatMoney,
  moneyEventText,
  zonedParts,
  type MoneyEventType,
} from '@dg/shared';
import type { DB } from '../db';
import { tz, type TripRow } from '../trips/repo';
import type { UserRow } from '../users/repo';
import {
  lite,
  loadMoney,
  paymentInfo,
  startedBought,
  usersById,
  type PaymentRow,
  type PoolRow,
} from './repo';

const HEADER = ['Date', 'Pool', 'Type', 'Who', 'Amount', 'Details'];

/** Plain dollars ("186.40") so spreadsheets can add them up. */
const dollars = (cents: number) => (cents / 100).toFixed(2);

/** "money-golden-hour-2028.csv" */
export function csvFilename(trip: Pick<TripRow, 'name' | 'start_date'>): string {
  const slug =
    trip.name
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'trip';
  return `money-${slug}-${trip.start_date.slice(0, 4)}.csv`;
}

/**
 * Everything about a trip's money for admins, as one table (Date, Pool, Type, Who, Amount,
 * Details): every pool (deleted ones too), each person's share, every payment and every change.
 * Times are camp time. Every cell goes through csvCell, which defuses spreadsheet formulas.
 * Private "Didn't get it" entries stay private: they read as waiting, like everyone else sees.
 */
export function moneyCsv(
  db: DB,
  trip: TripRow,
  viewer: UserRow,
  now: number,
): { filename: string; csv: string } {
  const zone = tz(trip);
  const when = (ms: number) => {
    const p = zonedParts(ms, zone);
    return `${p.date} ${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
  };
  const users = usersById(db);
  const nick = (id: string | null) => (id ? lite(users, id).nickname : '');
  const rows: (string | number | null)[][] = [HEADER];

  const pools = db
    .prepare('SELECT * FROM pools WHERE trip_id = ? ORDER BY created_at, rowid')
    .all(trip.id) as PoolRow[];
  const state = loadMoney(db, trip, now);
  for (const p of pools) {
    const details = [POOL_MODE_LABELS[p.mode]];
    if (startedBought(p)) details.push('already bought');
    else if (p.status === 'bought') {
      details.push(`bought ${when(p.bought_at ?? p.created_at)}`);
      if (p.mode !== 'pledge') details.push(`goal ${formatMoney(p.goal_cents)}`);
    } else details.push('open');
    if (p.pay_by) details.push(`pay by ${dayLabel(p.pay_by)}`);
    if (p.buy_on) details.push(`buys ${dayLabel(p.buy_on)}`);
    details.push(`started by ${nick(p.created_by)}`);
    if (p.link) details.push(p.link);
    if (p.deleted_at !== null)
      details.push(`deleted by ${nick(p.deleted_by)} ${when(p.deleted_at)}`);
    rows.push([
      when(p.created_at),
      p.name,
      'Pool',
      nick(p.collector_id),
      dollars(
        p.status === 'bought' && p.final_cents !== null
          ? p.final_cents
          : p.mode === 'pledge'
            ? (state.pool.get(p.id)?.math.totals.pledgedCents ?? 0)
            : p.goal_cents,
      ),
      details.join('; '),
    ]);
  }

  for (const ps of [...state.pools].reverse()) {
    for (const p of ps.math.people) {
      const details: string[] = [];
      if (p.isCollector) details.push('collector');
      if (p.pledgeCents !== null) details.push(`pledged ${formatMoney(p.pledgeCents)}`);
      if (!p.isCollector) details.push(`paid ${formatMoney(p.paidCents)}`);
      if (p.heldCents) details.push(`holds ${formatMoney(p.heldCents)} collected for this pool`);
      if (p.waitingCents) details.push(`waiting ${formatMoney(p.waitingCents)}`);
      if (p.forgivenCents) details.push(`forgiven ${formatMoney(p.forgivenCents)}`);
      if (p.waivedCents) details.push(`refund kept by the collector ${formatMoney(p.waivedCents)}`);
      if (p.balanceCents > 0) details.push(`owes ${formatMoney(p.balanceCents)}`);
      if (p.balanceCents < 0) details.push(`owed ${formatMoney(-p.balanceCents)} back`);
      rows.push([
        '',
        ps.row.name,
        'Share',
        nick(p.userId),
        dollars(p.shareCents),
        details.join('; '),
      ]);
    }
  }

  const payments = db
    .prepare('SELECT * FROM payments WHERE trip_id = ? ORDER BY created_at, rowid')
    .all(trip.id) as PaymentRow[];
  for (const row of payments) {
    const p = paymentInfo(db, users, row, viewer.id);
    // A payment whose pools were all erased from the trash has nothing left to show.
    if (!p.parts.length) continue;
    const who = `${p.payer.nickname} → ${p.recipient.nickname}${
      p.kind === 'pay' && p.forPerson.id !== p.payer.id ? ` for ${p.forPerson.nickname}` : ''
    }`;
    const details = [
      p.status === 'confirmed' && p.confirmedAt
        ? `confirmed ${when(p.confirmedAt)}`
        : p.status === 'disputed'
          ? 'didn’t get it'
          : p.status,
    ];
    if (p.app) details.push(`via ${PAY_APP_LABELS[p.app]}`);
    if (p.parts.length > 1) {
      details.push(p.parts.map((x) => `${x.poolName} ${formatMoney(x.cents)}`).join(' + '));
    }
    rows.push([
      when(p.createdAt),
      p.parts.map((x) => x.poolName).join(' + '),
      p.kind === 'pay' ? 'Payment' : 'Refund',
      who,
      dollars(p.cents),
      details.join('; '),
    ]);
  }

  const events = db
    .prepare(
      `SELECT e.*, COALESCE(p.name, e.pool_name) AS name FROM money_events e
       LEFT JOIN pools p ON p.id = e.pool_id
       WHERE e.trip_id = ? AND (e.visible_to IS NULL OR
         EXISTS (SELECT 1 FROM json_each(e.visible_to) j WHERE j.value = ?))
       ORDER BY e.created_at, e.rowid`,
    )
    .all(trip.id, viewer.id) as {
    actor_id: string | null;
    type: MoneyEventType;
    data: string;
    name: string | null;
    created_at: number;
  }[];
  for (const e of events) {
    const data = JSON.parse(e.data) as Record<string, unknown>;
    const actor = e.actor_id ? lite(users, e.actor_id) : null;
    rows.push([
      when(e.created_at),
      e.name ?? '',
      'Change',
      actor?.nickname ?? '',
      typeof data.cents === 'number' ? dollars(data.cents) : '',
      moneyEventText({ type: e.type, data, actor }),
    ]);
  }

  // A byte-order mark so spreadsheet apps read names with accents and emoji correctly.
  const csv = '﻿' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
  return { filename: csvFilename(trip), csv };
}
