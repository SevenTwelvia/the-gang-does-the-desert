import {
  dayLabel,
  formatMoney,
  moneyEventText,
  todayIn,
  type MoneyEvent,
  type MoneyEventType,
} from '@dg/shared/client';

/** Entries of these kinds, one after another on the same pool, fold into one line. */
const FOLDS: Partial<Record<MoneyEventType, { many: string; mine: (n: number) => string }>> = {
  paid: { many: 'say they paid', mine: (n) => `says they paid ${n} times` },
  confirmed: { many: 'were confirmed', mine: (n) => `confirmed ${n} payments` },
  pledged: { many: 'pledged', mine: (n) => `pledged ${n} times` },
  pledge_changed: { many: 'changed their pledges', mine: (n) => `changed a pledge ${n} times` },
  pledge_withdrawn: { many: 'withdrew pledges', mine: (n) => `withdrew ${n} pledges` },
  opted_in: { many: 'opted in', mine: (n) => `opted in ${n} times` },
  opted_out: { many: 'opted out', mine: (n) => `opted out ${n} times` },
  cancelled: { many: 'cancelled payments', mine: (n) => `cancelled ${n} payments` },
  forgiven: { many: 'were forgiven', mine: (n) => `forgave ${n} shares` },
};

/** How many alike entries in a row it takes to fold them. */
export const FOLD_AT = 3;

/** One line of the history: an entry, or several alike entries folded together. */
export type HistoryItem =
  | { kind: 'one'; event: MoneyEvent }
  | { kind: 'many'; key: string; events: MoneyEvent[]; text: string };

export interface HistoryDay {
  date: string;
  /** "Today · Mon, Jan 17", "Sun, Jan 16" */
  label: string;
  items: HistoryItem[];
}

/** "Sandy and 5 others say they paid", "Big Mike confirmed 6 payments". */
export function foldText(events: MoneyEvent[]): string {
  const fold = FOLDS[events[0]!.type];
  const actors = [...new Set(events.map((e) => e.actor?.nickname ?? 'Someone'))];
  if (actors.length === 1) {
    return `${actors[0]} ${fold?.mine(events.length) ?? `made ${events.length} changes`}`;
  }
  const others = actors.length - 1;
  // Confirmations are all by the collector; "were confirmed" reads oddly after names.
  if (events[0]!.type === 'confirmed')
    return `${actors[0]} and ${others} others confirmed payments`;
  if (events[0]!.type === 'forgiven') return `${actors[0]} and ${others} others forgave shares`;
  return `${actors[0]} and ${others} ${others === 1 ? 'other' : 'others'} ${fold?.many ?? 'made changes'}`;
}

/**
 * Splits entries (newest first) into days at camp, folding runs of alike entries (the same kind
 * on the same pool) so a busy evening of paybacks stays one line until it's tapped.
 */
export function historyDays(events: MoneyEvent[], timeZone: string, now: number): HistoryDay[] {
  const today = todayIn(timeZone, now);
  const days: HistoryDay[] = [];
  for (const e of events) {
    const date = todayIn(timeZone, e.at);
    let day = days[days.length - 1];
    if (!day || day.date !== date) {
      day = {
        date,
        label: date === today ? `Today · ${dayLabel(date)}` : dayLabel(date),
        items: [],
      };
      days.push(day);
    }
    day.items.push({ kind: 'one', event: e });
  }
  for (const day of days) {
    const out: HistoryItem[] = [];
    let run: MoneyEvent[] = [];
    const flush = () => {
      if (run.length >= FOLD_AT) {
        out.push({ kind: 'many', key: run[0]!.id, events: run, text: foldText(run) });
      } else {
        for (const event of run) out.push({ kind: 'one', event });
      }
      run = [];
    };
    for (const item of day.items) {
      if (item.kind !== 'one') continue;
      const e = item.event;
      const prev = run[run.length - 1];
      const alike =
        prev && FOLDS[e.type] && prev.type === e.type && prev.pool?.id === e.pool?.id && !e.private;
      if (!alike) flush();
      run.push(e);
      if (!FOLDS[e.type] || e.private) flush();
    }
    flush();
    day.items = out;
  }
  return days;
}

/** Where a payment stands, from its newest entry: shown next to its "says they paid" line. */
export type PaymentState = 'waiting' | 'confirmed' | 'disputed' | 'cancelled';

export function paymentStates(events: MoneyEvent[]): Map<string, PaymentState> {
  const out = new Map<string, PaymentState>();
  // Newest first: the first entry seen for a payment says where it stands now.
  for (const e of events) {
    if (!e.paymentId || out.has(e.paymentId)) continue;
    if (e.type === 'confirmed') out.set(e.paymentId, 'confirmed');
    else if (e.type === 'cancelled') out.set(e.paymentId, 'cancelled');
    else if (e.type === 'disputed') out.set(e.paymentId, 'disputed');
    else if (e.type === 'paid' || e.type === 'resent' || e.type === 'unconfirmed')
      out.set(e.paymentId, 'waiting');
  }
  return out;
}

/** An entry in words, with "you" for the viewer where the money came to them. */
export function eventText(e: MoneyEvent, myNickname: string): string {
  if (e.type === 'paid' && e.data.recipient === myNickname) {
    const cents = typeof e.data.cents === 'number' ? e.data.cents : 0;
    const who = e.actor?.nickname ?? 'Someone';
    if (e.data.kind === 'refund')
      return `${who} says they sent you a ${formatMoney(cents, { short: true })} refund`;
    const forName = typeof e.data.forName === 'string' && e.data.forName ? e.data.forName : null;
    return `${who} says they paid you ${formatMoney(cents, { short: true })}${forName ? ` for ${forName}` : ''}`;
  }
  return moneyEventText(e);
}

/** Extra words under an edit: "Name: Firewood → Firewood & kindling". */
export function eventDetail(e: MoneyEvent): string | null {
  if (e.type !== 'pool_edited' || !Array.isArray(e.data.changes)) return null;
  const changes = e.data.changes as { field?: unknown; from?: unknown; to?: unknown }[];
  if (changes.length === 1 && changes[0]!.field === 'Goal') return null;
  return changes
    .map((c) => {
      const from = typeof c.from === 'string' && c.from ? c.from : 'none';
      const to = typeof c.to === 'string' && c.to ? c.to : 'none';
      // Long notes would swamp the list: the field name is enough.
      return from.length + to.length > 60 ? String(c.field) : `${String(c.field)}: ${from} → ${to}`;
    })
    .join(' · ');
}
