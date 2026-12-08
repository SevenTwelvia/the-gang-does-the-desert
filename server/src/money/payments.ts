import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  allocatePayment,
  createPaymentSchema,
  recordPaymentSchema,
  toPay,
  type PaymentInfo,
  type PoolDetail,
} from '@dg/shared';
import { requireAdmin, requireAuth } from '../auth/guards';
import { postSystemSafely } from '../chat/posts';
import { tx, type DB } from '../db';
import { badRequest, conflict, forbidden, notFound, parse } from '../http/errors';
import type { Services } from '../services';
import { canSeeTrip, getTrip, type TripRow } from '../trips/repo';
import type { UserRow } from '../users/repo';
import { newId } from '../util/crypto';
import {
  moneyChanged,
  paymentStory,
  tellConfirmed,
  tellCancelledAway,
  tellCounted,
  tellDisputed,
  tellPaid,
  tellRecorded,
  type PaymentStory,
} from './alerts';
import {
  canTapGotIt,
  debtLines,
  getPayment,
  getPool,
  loadMoney,
  logEvent,
  paymentInfo,
  poolDetail,
  recipientAway,
  usersById,
  type PaymentRow,
} from './repo';

const NO_PAYMENT = 'We couldn’t find that payment.';

type PaymentEvent = 'paid' | 'confirmed' | 'disputed' | 'resent' | 'unconfirmed' | 'cancelled';

/**
 * One history entry per pool the payment covers (each with that pool's part, and the whole
 * payment's amount), so every pool's history shows its own share of it. Private entries are
 * seen by the people involved only; `extra` adds to each entry's details.
 */
export function logPaymentParts(
  db: DB,
  p: PaymentStory,
  actorId: string,
  type: PaymentEvent,
  now: number,
  opts: { private?: boolean; extra?: Record<string, unknown> } = {},
): void {
  const parts = db
    .prepare(
      `SELECT pp.pool_id, pp.cents, pl.name FROM payment_parts pp
       JOIN pools pl ON pl.id = pp.pool_id WHERE pp.payment_id = ? ORDER BY pp.rowid`,
    )
    .all(p.payment.id) as { pool_id: string; cents: number; name: string }[];
  for (const part of parts) {
    logEvent(
      db,
      {
        tripId: p.payment.trip_id,
        pool: { id: part.pool_id, name: part.name },
        paymentId: p.payment.id,
        actorId,
        type,
        data: {
          cents: part.cents,
          // The whole payment: an Undo on one pool's entry takes back every part of it.
          total: p.payment.cents,
          kind: p.payment.kind,
          payer: p.payer.nickname,
          recipient: p.recipient.nickname,
          // Whose Received it is: they can undo one that counted without it, once they're back.
          recipientId: p.recipient.id,
          ...(p.forUser.id !== p.payer.id ? { forName: p.forUser.nickname } : {}),
          ...opts.extra,
        },
        ...(opts.private ? { visibleTo: [p.payer.id, p.recipient.id, p.forUser.id] } : {}),
      },
      now,
    );
  }
}

/** Whether a confirmed payment last counted without being confirmed (its person paid couldn't open the trip). */
function countedWithoutGotIt(db: DB, paymentId: string): boolean {
  const row = db
    .prepare(
      `SELECT data FROM money_events WHERE payment_id = ? AND type = 'confirmed'
       ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    )
    .get(paymentId) as { data: string } | undefined;
  return !!row && (JSON.parse(row.data) as { reason?: unknown }).reason === 'no_access';
}

/** Counts a payment without being confirmed, now: logged as such (and why) by whoever sent it. */
function countWithoutGotIt(db: DB, p: PaymentStory, now: number): void {
  db.prepare(
    "UPDATE payments SET status = 'confirmed', confirmed_at = ?, updated_at = ? WHERE id = ?",
  ).run(now, now, p.payment.id);
  logPaymentParts(db, p, p.payer.id, 'confirmed', now, { extra: { reason: 'no_access' } });
}

/**
 * Refunds still waiting for the Received of someone who can't open the trip anymore (they left the
 * group, or a guest whose trip ended without them) count from now, as a refund sent to someone
 * like that does: nobody could ever tap Received on them. The collector who sent each one is told.
 * Part of the hourly money job, in the daytime at camp.
 */
export function settleAwayRefunds(s: Services, trip: TripRow, now: number): void {
  const rows = s.db
    .prepare(
      `SELECT * FROM payments WHERE trip_id = ? AND kind = 'refund' AND status = 'waiting'
       ORDER BY created_at, rowid`,
    )
    .all(trip.id) as PaymentRow[];
  const users = usersById(s.db);
  const counted = rows.filter((p) => recipientAway(s.db, users, p, trip, now));
  if (!counted.length) return;
  for (const p of counted) {
    tx(s.db, () => countWithoutGotIt(s.db, paymentStory(s.db, p, users), now));
    tellCounted(s, paymentStory(s.db, getPayment(s.db, p.id)!, users), trip, now);
  }
  moneyChanged(s, trip);
}

/** Whether the person who sent a payment can't open the trip anymore, so can't answer for it. */
function payerAway(db: DB, users: Map<string, UserRow>, p: PaymentRow, trip: TripRow, now: number) {
  const u = users.get(p.payer_id);
  return !u || !canTapGotIt(db, u, trip, now);
}

/**
 * Cancels a "Not received" whose payer can't open the trip anymore: only they could say it was
 * sent or cancel it. Logged for everyone, by the person paid (who said it didn't arrive), and why.
 */
function cancelForAway(db: DB, p: PaymentStory, now: number): void {
  db.prepare("UPDATE payments SET status = 'cancelled', updated_at = ? WHERE id = ?").run(
    now,
    p.payment.id,
  );
  logPaymentParts(db, p, p.recipient.id, 'cancelled', now, { extra: { reason: 'no_access' } });
}

/**
 * Payments marked "Not received" whose payer can't open the trip anymore (they left the group,
 * or a guest whose trip ended without them): nobody can answer them, so they're cancelled. What
 * they paid toward is owed again (the collector can forgive it), and a refund from an earlier
 * collector is owed again by whoever collects now. The person paid is told. Part of the hourly
 * money job, in the daytime at camp.
 */
export function cancelAwayDisputes(s: Services, trip: TripRow, now: number): void {
  const rows = s.db
    .prepare(
      `SELECT * FROM payments WHERE trip_id = ? AND status = 'disputed'
       ORDER BY created_at, rowid`,
    )
    .all(trip.id) as PaymentRow[];
  const users = usersById(s.db);
  const away = rows.filter((p) => payerAway(s.db, users, p, trip, now));
  if (!away.length) return;
  for (const p of away) {
    tx(s.db, () => cancelForAway(s.db, paymentStory(s.db, p, users), now));
    tellCancelledAway(s, paymentStory(s.db, getPayment(s.db, p.id)!, users), trip, now);
  }
  moneyChanged(s, trip);
}

/**
 * "I paid", and what follows it (requirements §6). A payment counts only once the person paid
 * taps Received, except a refund to someone who can't see the trip anymore (they left the group, or
 * a guest who didn't go once it's over): nobody could confirm it, so it counts at once (one
 * already waiting for them counts once the money job sees it). Nobody pays someone like that, and
 * a payment already waiting for them is the payer's to cancel.
 * "Not received" stays between the payer, the recipient and the person it was for.
 * Only the recipient confirms, disputes or undoes; only the payer answers a "Not received" or
 * cancels. A confirmed payment can't be cancelled: the recipient can undo Received instead.
 */
export function registerPaymentRoutes(app: FastifyInstance, s: Services): void {
  /** Open apps of people who can see the trip refetch its money. */
  const changed = (trip: TripRow) => moneyChanged(s, trip);

  /** A payment on a trip the viewer can see, or a 404. */
  function seePayment(user: UserRow, id: string): { payment: PaymentRow; trip: TripRow } {
    const payment = getPayment(s.db, id);
    const trip = payment && getTrip(s.db, payment.trip_id);
    if (!payment || !trip || !canSeeTrip(s.db, user, trip, s.now())) throw notFound(NO_PAYMENT);
    return { payment, trip };
  }

  /** The payment's people and pools, read fresh (for alerts and the history). */
  const story = (id: string): PaymentStory =>
    paymentStory(s.db, getPayment(s.db, id)!, usersById(s.db));

  const logParts = (
    p: PaymentStory,
    actorId: string,
    type: PaymentEvent,
    now: number,
    opts?: { private?: boolean; extra?: Record<string, unknown> },
  ) => logPaymentParts(s.db, p, actorId, type, now, opts);

  const info = (user: UserRow, id: string, trip: TripRow): { payment: PaymentInfo } => ({
    payment: paymentInfo(s.db, usersById(s.db), getPayment(s.db, id)!, user.id, {
      trip,
      now: s.now(),
    }),
  });

  const setStatus = (id: string, status: PaymentRow['status'], now: number) =>
    s.db
      .prepare('UPDATE payments SET status = ?, updated_at = ? WHERE id = ?')
      .run(status, now, id);

  /**
   * "I paid": a share to its collector (for yourself or someone else), or a refund a collector
   * sends back. It's spread over that collector's pools by the earliest pay-by date unless the
   * parts are given, and can't be more than is owed.
   */
  app.post('/api/payments', async (req): Promise<{ payment: PaymentInfo }> => {
    const { user } = requireAuth(req);
    const input = parse(createPaymentSchema, req.body);
    const trip = getTrip(s.db, input.tripId);
    if (!trip || !canSeeTrip(s.db, user, trip, s.now())) {
      throw notFound('We couldn’t find that trip.');
    }
    const now = s.now();
    const id = newId();
    // Whether it counts at once: a refund to someone who can't see the trip anymore.
    const countsNow = tx(s.db, () => {
      const state = loadMoney(s.db, trip, now);
      const to = state.users.get(input.to);
      if (!to) throw notFound('We couldn’t find that person.');
      if (to.id === user.id) throw badRequest('You can’t pay yourself.', 'to');
      // Only someone who can still open the trip can confirm it. Nobody pays a collector
      // like that (the pool gets handed off); a refund still goes to them, and counts as soon as
      // the collector says it's sent, since nobody could ever tap Received on it.
      const away = !canTapGotIt(s.db, to, trip, now);
      if (away && input.kind !== 'refund') {
        throw conflict(
          `${to.nickname} can’t take payments for this trip anymore. Ask an organizer to hand off collecting.`,
        );
      }
      let forUser: UserRow;
      if (input.kind === 'refund') {
        if (input.forUserId && input.forUserId !== to.id) {
          throw badRequest('A refund goes to the person it’s for.', 'forUserId');
        }
        forUser = to;
      } else {
        const other = input.forUserId ? state.users.get(input.forUserId) : user;
        if (!other) throw notFound('We couldn’t find that person.');
        forUser = other;
      }
      const lines =
        input.kind === 'refund'
          ? debtLines(state, 'refund', user.id, to.id)
          : debtLines(state, 'pay', to.id, forUser.id);
      const owed = lines.reduce((a, l) => a + l.cents, 0);
      const who =
        forUser.id === user.id || input.kind === 'refund' ? 'you owe' : `${forUser.nickname} owes`;
      if (owed === 0) {
        throw conflict(
          input.kind === 'refund'
            ? `You don’t owe ${to.nickname} a refund right now.`
            : forUser.id === user.id
              ? `You don’t owe ${to.nickname} anything right now.`
              : `${forUser.nickname} doesn’t owe ${to.nickname} anything right now.`,
        );
      }
      if (input.cents > owed) throw badRequest(`That’s more than ${who} ${to.nickname}.`, 'cents');

      let parts: { poolId: string; cents: number }[];
      if (input.parts) {
        const seen = new Set<string>();
        for (const part of input.parts) {
          const line = lines.find((l) => l.poolId === part.poolId);
          if (!line || seen.has(part.poolId)) {
            throw badRequest(
              `Each part has to be a different pool ${to.nickname} collects, where ${who} money.`,
              'parts',
            );
          }
          if (part.cents > line.cents) {
            const name = state.pool.get(part.poolId)!.row.name;
            throw badRequest(`That’s more than ${who} on ${name}.`, 'parts');
          }
          seen.add(part.poolId);
        }
        if (input.parts.reduce((a, p) => a + p.cents, 0) !== input.cents) {
          throw badRequest('The parts have to add up to the amount.', 'parts');
        }
        parts = input.parts;
      } else {
        parts = allocatePayment(input.cents, lines)!;
      }

      s.db
        .prepare(
          `INSERT INTO payments (id, trip_id, kind, payer_id, recipient_id, for_user_id, cents, app,
             status, created_at, updated_at, confirmed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          trip.id,
          input.kind,
          user.id,
          to.id,
          forUser.id,
          input.cents,
          input.app ?? null,
          away ? 'confirmed' : 'waiting',
          now,
          now,
          away ? now : null,
        );
      const add = s.db.prepare(
        'INSERT INTO payment_parts (payment_id, pool_id, cents) VALUES (?, ?, ?)',
      );
      for (const part of parts) add.run(id, part.poolId, part.cents);
      logParts(story(id), user.id, 'paid', now);
      // Logged as counting without being confirmed, and why.
      if (away) logParts(story(id), user.id, 'confirmed', now, { extra: { reason: 'no_access' } });
      return away;
    });
    // They can't open the trip, so there's nothing to tell them about it.
    if (!countsNow) tellPaid(s, story(id));
    changed(trip);
    return info(user, id, trip);
  });

  /**
   * The person paid; for Received and undoing it, admins too (but not on a payment they sent
   * themselves: nobody confirms their own payment).
   */
  const recipientOnly = (
    user: UserRow,
    payment: PaymentRow,
    what: string,
    opts: { admins?: boolean } = {},
  ) => {
    if (
      opts.admins &&
      user.is_admin === 1 &&
      user.status === 'active' &&
      payment.payer_id !== user.id
    ) {
      return;
    }
    if (payment.recipient_id !== user.id) {
      const name = usersById(s.db).get(payment.recipient_id)?.nickname ?? 'the person paid';
      throw forbidden(`Only ${name} can ${what} on this payment.`);
    }
  };
  const params = (req: FastifyRequest) => req.params as { id: string };

  /** Received: it counts as paid from now on. */
  app.post('/api/payments/:id/confirm', async (req): Promise<{ payment: PaymentInfo }> => {
    const { user } = requireAuth(req);
    const { payment, trip } = seePayment(user, params(req).id);
    recipientOnly(user, payment, 'tap Received', { admins: true });
    if (payment.status === 'confirmed') return info(user, payment.id, trip);
    if (payment.status === 'cancelled') throw conflict('This payment was cancelled.');
    const now = s.now();
    tx(s.db, () => {
      s.db
        .prepare(
          "UPDATE payments SET status = 'confirmed', confirmed_at = ?, updated_at = ? WHERE id = ?",
        )
        .run(now, now, payment.id);
      logParts(story(payment.id), user.id, 'confirmed', now);
    });
    // It counts: the alerts asking either of them to act on it are done with.
    s.notifier.markReadAbout(payment.recipient_id, ['money_paid'], payment.id);
    s.notifier.markReadAbout(payment.payer_id, ['money_disputed'], payment.id);
    tellConfirmed(s, story(payment.id));
    changed(trip);
    // "Big Mike confirmed Dusty's $38.31 payment": once per payment, even if Received is undone
    // and tapped again.
    postSystemSafely(
      s,
      {
        type: 'payment_confirmed',
        tripId: trip.id,
        recipientId: user.id,
        payerId: payment.payer_id,
        forPersonId:
          payment.kind === 'pay' && payment.for_user_id !== payment.payer_id
            ? payment.for_user_id
            : null,
        kind: payment.kind,
        cents: payment.cents,
      },
      trip.id,
      `payment-confirmed:${payment.id}`,
    );
    return info(user, payment.id, trip);
  });

  /** "Not received": privately asks the payer to check. */
  app.post('/api/payments/:id/dispute', async (req): Promise<{ payment: PaymentInfo }> => {
    const { user } = requireAuth(req);
    const { payment, trip } = seePayment(user, params(req).id);
    recipientOnly(user, payment, 'tap Not received');
    if (payment.status === 'disputed') return info(user, payment.id, trip);
    if (payment.status !== 'waiting') {
      throw conflict('Only a payment waiting to be confirmed can be marked as not received.');
    }
    const now = s.now();
    // Only the payer can answer a "Not received". One who can't open the trip anymore never
    // will, so it's cancelled at once instead: what it paid toward is owed again.
    if (payerAway(s.db, usersById(s.db), payment, trip, now)) {
      tx(s.db, () => cancelForAway(s.db, story(payment.id), now));
      tellCancelledAway(s, story(payment.id), trip, now, { except: user.id });
      changed(trip);
      return info(user, payment.id, trip);
    }
    tx(s.db, () => {
      setStatus(payment.id, 'disputed', now);
      logParts(story(payment.id), user.id, 'disputed', now, { private: true });
    });
    tellDisputed(s, story(payment.id));
    changed(trip);
    return info(user, payment.id, trip);
  });

  /**
   * Undo: a confirmed payment goes back to waiting (logged for everyone); a "Not received" is
   * taken back quietly (only the people involved see it, as the person paid taking it back).
   * A refund that counted without being confirmed while the person paid couldn't open the trip can be
   * undone by them the same way once they can again. Undoing again changes nothing, like any
   * repeated action.
   */
  app.post('/api/payments/:id/undo', async (req): Promise<{ payment: PaymentInfo }> => {
    const { user } = requireAuth(req);
    const { payment, trip } = seePayment(user, params(req).id);
    recipientOnly(user, payment, 'undo that', {
      // One that counted without being confirmed is only its person's to take back.
      admins: !countedWithoutGotIt(s.db, payment.id),
    });
    if (payment.status === 'waiting') return info(user, payment.id, trip);
    if (payment.status === 'cancelled') throw conflict('This payment was cancelled.');
    const now = s.now();
    // One an admin recorded never had an "I paid" to go back to: undoing it takes it away.
    if (payment.recorded_by) {
      tx(s.db, () => {
        setStatus(payment.id, 'cancelled', now);
        logParts(story(payment.id), user.id, 'cancelled', now, { extra: { recorded: true } });
      });
      s.notifier.markReadAbout(payment.payer_id, ['money_confirmed'], payment.id);
      s.notifier.markReadAbout(payment.recipient_id, ['money_confirmed'], payment.id);
      changed(trip);
      return info(user, payment.id, trip);
    }
    tx(s.db, () => {
      s.db
        .prepare(
          "UPDATE payments SET status = 'waiting', confirmed_at = NULL, updated_at = ? WHERE id = ?",
        )
        .run(now, payment.id);
      if (payment.status === 'confirmed') {
        // One that counted without being confirmed (they couldn't open the trip then) says so.
        const counted = countedWithoutGotIt(s.db, payment.id);
        logParts(story(payment.id), user.id, 'unconfirmed', now, {
          ...(counted ? { extra: { reason: 'no_access' } } : {}),
        });
      } else {
        logParts(story(payment.id), user.id, 'resent', now, {
          private: true,
          extra: { undo: true },
        });
      }
    });
    // What the payer (and whoever it was for) heard about it no longer holds: it's waiting again.
    if (payment.status === 'confirmed') {
      s.notifier.markReadAbout(payment.payer_id, ['money_confirmed'], payment.id);
      if (payment.for_user_id !== payment.payer_id) {
        s.notifier.markReadAbout(payment.for_user_id, ['money_confirmed'], payment.id);
      }
    } else {
      s.notifier.markReadAbout(payment.payer_id, ['money_disputed'], payment.id);
    }
    changed(trip);
    return info(user, payment.id, trip);
  });

  /**
   * The payer's answer to "Not received": it was sent, so it waits to be confirmed again. When the
   * person paid can't open the trip anymore, nobody could confirm: a refund then counts at once
   * (as one sent to them now would), and a payment is the payer's to cancel instead.
   */
  app.post('/api/payments/:id/resend', async (req): Promise<{ payment: PaymentInfo }> => {
    const { user } = requireAuth(req);
    const { payment, trip } = seePayment(user, params(req).id);
    if (payment.payer_id !== user.id) throw forbidden('Only the person who paid can answer that.');
    if (payment.status === 'waiting') return info(user, payment.id, trip);
    if (payment.status !== 'disputed') {
      throw conflict('Only a payment marked as not received can be sent again.');
    }
    const now = s.now();
    const to = usersById(s.db).get(payment.recipient_id);
    const away = !to || !canTapGotIt(s.db, to, trip, now);
    if (away && payment.kind === 'pay') {
      throw conflict(
        `${to?.nickname ?? 'They'} can’t see this trip anymore, so nobody can confirm it. Cancel it, then pay whoever collects now.`,
      );
    }
    tx(s.db, () => {
      if (!away) setStatus(payment.id, 'waiting', now);
      logParts(story(payment.id), user.id, 'resent', now, { private: true });
      if (away) countWithoutGotIt(s.db, story(payment.id), now);
    });
    // Answered: the "Not received" alerts are done with.
    s.notifier.markReadAbout(user.id, ['money_disputed'], payment.id);
    if (!away) tellPaid(s, story(payment.id), { resent: true });
    changed(trip);
    return info(user, payment.id, trip);
  });

  /** The payer cancels a payment that isn't confirmed (sent by mistake, or never sent). */
  app.delete('/api/payments/:id', async (req): Promise<{ payment: PaymentInfo }> => {
    const { user } = requireAuth(req);
    const { payment, trip } = seePayment(user, params(req).id);
    if (payment.payer_id !== user.id) throw forbidden('Only the person who paid can cancel it.');
    if (payment.status === 'cancelled') return info(user, payment.id, trip);
    if (payment.status === 'confirmed') {
      const to = usersById(s.db).get(payment.recipient_id);
      const name = to?.nickname ?? 'They';
      // A refund that counted without being confirmed (or one confirmed before they lost the trip).
      if (to && !canTapGotIt(s.db, to, trip, s.now())) {
        throw conflict(
          `This already counts. ${name} can’t see this trip anymore, so it can’t be undone.`,
        );
      }
      if (payment.recorded_by) {
        throw conflict(
          `An admin recorded this payment. ${name} or an admin can undo it if it’s wrong.`,
        );
      }
      // It counted while they couldn't open the trip, and they can again: nobody tapped Received,
      // but they can undo it, like any Received.
      if (countedWithoutGotIt(s.db, payment.id)) {
        throw conflict(
          `This counted without being confirmed while ${name} couldn’t see the trip. Ask them to undo it from the change history if it didn’t arrive.`,
        );
      }
      throw conflict(`${name} already tapped Received. Ask them to undo it if it’s wrong.`);
    }
    const now = s.now();
    tx(s.db, () => {
      setStatus(payment.id, 'cancelled', now);
      logParts(story(payment.id), user.id, 'cancelled', now);
    });
    // Its "Not received" and "can't confirm" alerts are done with, and so are the ones telling
    // the person paid (and whoever it was for) that it was sent.
    s.notifier.markReadAbout(user.id, ['money_disputed'], payment.id);
    s.notifier.markReadAbout(payment.recipient_id, ['money_paid'], payment.id);
    s.notifier.markReadAbout(payment.for_user_id, ['money_paid_for_you'], payment.id);
    changed(trip);
    return info(user, payment.id, trip);
  });

  /**
   * Admins record that someone paid a pool's collector (cash at camp, say): it counts at once,
   * with no "I paid" and no Received. All of what they have left to pay on the pool unless an
   * amount is given. The collector or an admin can undo it, which takes it away.
   */
  app.post('/api/pools/:id/record', async (req): Promise<{ pool: PoolDetail }> => {
    const { user } = requireAdmin(req);
    const pool = getPool(s.db, (req.params as { id: string }).id);
    const trip = pool && pool.deleted_at === null ? getTrip(s.db, pool.trip_id) : undefined;
    if (!pool || !trip || !canSeeTrip(s.db, user, trip, s.now())) {
      throw notFound('We couldn’t find that pool.');
    }
    const input = parse(recordPaymentSchema, req.body);
    const now = s.now();
    const id = newId();
    tx(s.db, () => {
      const state = loadMoney(s.db, trip, now);
      const ps = state.pool.get(pool.id)!;
      const person = state.users.get(input.userId);
      const p = ps.byUser.get(input.userId);
      if (!person || !p) throw notFound('That person isn’t in this pool.');
      if (p.isCollector) throw conflict('The collector’s own share already counts as paid.');
      const left = toPay(p.balanceCents, p.waitingCents);
      if (left <= 0) {
        throw conflict(
          p.waitingCents > 0 && p.balanceCents > 0
            ? `What ${person.nickname} owes on this pool is waiting to be confirmed. Confirm it instead.`
            : `${person.nickname} has nothing left to pay on this pool.`,
        );
      }
      const cents = input.cents ?? left;
      if (cents > left) {
        throw badRequest(
          `That’s more than ${person.nickname} has left to pay on this pool.`,
          'cents',
        );
      }
      s.db
        .prepare(
          `INSERT INTO payments (id, trip_id, kind, payer_id, recipient_id, for_user_id, cents, app,
             status, created_at, updated_at, confirmed_at, recorded_by)
           VALUES (?, ?, 'pay', ?, ?, ?, ?, ?, 'confirmed', ?, ?, ?, ?)`,
        )
        .run(
          id,
          trip.id,
          person.id,
          ps.row.collector_id,
          person.id,
          cents,
          input.app ?? null,
          now,
          now,
          now,
          user.id,
        );
      s.db
        .prepare('INSERT INTO payment_parts (payment_id, pool_id, cents) VALUES (?, ?, ?)')
        .run(id, pool.id, cents);
      logParts(story(id), user.id, 'confirmed', now, { extra: { recorded: true } });
    });
    tellRecorded(s, story(id), user);
    changed(trip);
    const state = loadMoney(s.db, trip, now);
    return { pool: poolDetail(s.db, state, state.pool.get(pool.id)!, user, now) };
  });
}
