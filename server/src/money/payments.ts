import type { FastifyInstance, FastifyRequest } from 'fastify';
import { allocatePayment, createPaymentSchema, type PaymentInfo } from '@dg/shared';
import { requireAuth } from '../auth/guards';
import { tx } from '../db';
import { badRequest, conflict, forbidden, notFound, parse } from '../http/errors';
import type { Services } from '../services';
import { canSeeTrip, getTrip, type TripRow } from '../trips/repo';
import type { UserRow } from '../users/repo';
import { newId } from '../util/crypto';
import { tellConfirmed, tellDisputed, tellPaid, type PaymentStory } from './alerts';
import {
  debtLines,
  getPayment,
  loadMoney,
  logEvent,
  paymentInfo,
  usersById,
  type PaymentRow,
} from './repo';

const NO_PAYMENT = 'We couldn’t find that payment.';

/**
 * "I paid", and what follows it (requirements §6). A payment counts only once the person paid
 * taps Got it. "Didn't get it" stays between the payer, the recipient and the person it was for.
 * Only the recipient confirms, disputes or undoes; only the payer answers a "Didn't get it" or
 * cancels. A confirmed payment can't be cancelled: the recipient can undo Got it instead.
 */
export function registerPaymentRoutes(app: FastifyInstance, s: Services): void {
  const changed = (tripId: string) => s.hub.broadcast({ type: 'money-changed', tripId });

  /** A payment on a trip the viewer can see, or a 404. */
  function seePayment(user: UserRow, id: string): { payment: PaymentRow; trip: TripRow } {
    const payment = getPayment(s.db, id);
    const trip = payment && getTrip(s.db, payment.trip_id);
    if (!payment || !trip || !canSeeTrip(s.db, user, trip, s.now())) throw notFound(NO_PAYMENT);
    return { payment, trip };
  }

  /** The payment's people and pools, read fresh (for alerts and the history). */
  function story(id: string): PaymentStory {
    const payment = getPayment(s.db, id)!;
    const users = usersById(s.db);
    const pools = s.db
      .prepare(
        `SELECT pl.name FROM payment_parts pp JOIN pools pl ON pl.id = pp.pool_id
         WHERE pp.payment_id = ? ORDER BY pp.rowid`,
      )
      .all(id) as { name: string }[];
    return {
      payment,
      payer: users.get(payment.payer_id)!,
      recipient: users.get(payment.recipient_id)!,
      forUser: users.get(payment.for_user_id)!,
      pools: pools.map((p) => p.name),
    };
  }

  /**
   * One history entry per pool the payment covers (each with that pool's part), so every pool's
   * history shows its own share of it. Private entries are seen by the people involved only.
   */
  function logParts(
    p: PaymentStory,
    actorId: string,
    type: 'paid' | 'confirmed' | 'disputed' | 'resent' | 'unconfirmed' | 'cancelled',
    now: number,
    opts: { private?: boolean } = {},
  ): void {
    const parts = s.db
      .prepare(
        `SELECT pp.pool_id, pp.cents, pl.name FROM payment_parts pp
         JOIN pools pl ON pl.id = pp.pool_id WHERE pp.payment_id = ? ORDER BY pp.rowid`,
      )
      .all(p.payment.id) as { pool_id: string; cents: number; name: string }[];
    for (const part of parts) {
      logEvent(
        s.db,
        {
          tripId: p.payment.trip_id,
          pool: { id: part.pool_id, name: part.name },
          paymentId: p.payment.id,
          actorId,
          type,
          data: {
            cents: part.cents,
            kind: p.payment.kind,
            payer: p.payer.nickname,
            recipient: p.recipient.nickname,
            ...(p.forUser.id !== p.payer.id ? { forName: p.forUser.nickname } : {}),
          },
          ...(opts.private ? { visibleTo: [p.payer.id, p.recipient.id, p.forUser.id] } : {}),
        },
        now,
      );
    }
  }

  const info = (user: UserRow, id: string): { payment: PaymentInfo } => ({
    payment: paymentInfo(s.db, usersById(s.db), getPayment(s.db, id)!, user.id),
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
    tx(s.db, () => {
      const state = loadMoney(s.db, trip, now);
      const to = state.users.get(input.to);
      if (!to) throw notFound('We couldn’t find that person.');
      if (to.id === user.id) throw badRequest('You can’t pay yourself.', 'to');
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
             status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'waiting', ?, ?)`,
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
          now,
          now,
        );
      const add = s.db.prepare(
        'INSERT INTO payment_parts (payment_id, pool_id, cents) VALUES (?, ?, ?)',
      );
      for (const part of parts) add.run(id, part.poolId, part.cents);
      logParts(story(id), user.id, 'paid', now);
    });
    tellPaid(s, story(id));
    changed(trip.id);
    return info(user, id);
  });

  const recipientOnly = (user: UserRow, payment: PaymentRow, what: string) => {
    if (payment.recipient_id !== user.id) {
      const name = usersById(s.db).get(payment.recipient_id)?.nickname ?? 'the person paid';
      throw forbidden(`Only ${name} can ${what} on this payment.`);
    }
  };
  const params = (req: FastifyRequest) => req.params as { id: string };

  /** Got it: it counts as paid from now on. */
  app.post('/api/payments/:id/confirm', async (req): Promise<{ payment: PaymentInfo }> => {
    const { user } = requireAuth(req);
    const { payment, trip } = seePayment(user, params(req).id);
    recipientOnly(user, payment, 'tap Got it');
    if (payment.status === 'confirmed') return info(user, payment.id);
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
    tellConfirmed(s, story(payment.id));
    changed(trip.id);
    return info(user, payment.id);
  });

  /** "Didn't get it": privately asks the payer to check. */
  app.post('/api/payments/:id/dispute', async (req): Promise<{ payment: PaymentInfo }> => {
    const { user } = requireAuth(req);
    const { payment, trip } = seePayment(user, params(req).id);
    recipientOnly(user, payment, 'tap Didn’t get it');
    if (payment.status === 'disputed') return info(user, payment.id);
    if (payment.status !== 'waiting') {
      throw conflict('Only a payment waiting for Got it can be marked as not received.');
    }
    const now = s.now();
    tx(s.db, () => {
      setStatus(payment.id, 'disputed', now);
      logParts(story(payment.id), user.id, 'disputed', now, { private: true });
    });
    tellDisputed(s, story(payment.id));
    changed(trip.id);
    return info(user, payment.id);
  });

  /**
   * Undo: a confirmed payment goes back to waiting (logged for everyone); a "Didn't get it" is
   * taken back quietly (only the people involved see it).
   */
  app.post('/api/payments/:id/undo', async (req): Promise<{ payment: PaymentInfo }> => {
    const { user } = requireAuth(req);
    const { payment, trip } = seePayment(user, params(req).id);
    recipientOnly(user, payment, 'undo that');
    if (payment.status !== 'confirmed' && payment.status !== 'disputed') {
      throw conflict('There’s nothing to undo on this payment.');
    }
    const now = s.now();
    tx(s.db, () => {
      s.db
        .prepare(
          "UPDATE payments SET status = 'waiting', confirmed_at = NULL, updated_at = ? WHERE id = ?",
        )
        .run(now, payment.id);
      if (payment.status === 'confirmed') {
        logParts(story(payment.id), user.id, 'unconfirmed', now);
      } else {
        logParts(story(payment.id), user.id, 'resent', now, { private: true });
      }
    });
    changed(trip.id);
    return info(user, payment.id);
  });

  /** The payer's answer to "Didn't get it": it was sent, so it waits for Got it again. */
  app.post('/api/payments/:id/resend', async (req): Promise<{ payment: PaymentInfo }> => {
    const { user } = requireAuth(req);
    const { payment, trip } = seePayment(user, params(req).id);
    if (payment.payer_id !== user.id) throw forbidden('Only the person who paid can answer that.');
    if (payment.status === 'waiting') return info(user, payment.id);
    if (payment.status !== 'disputed') {
      throw conflict('Only a payment marked as not received can be sent again.');
    }
    const now = s.now();
    tx(s.db, () => {
      setStatus(payment.id, 'waiting', now);
      logParts(story(payment.id), user.id, 'resent', now, { private: true });
    });
    tellPaid(s, story(payment.id), { resent: true });
    changed(trip.id);
    return info(user, payment.id);
  });

  /** The payer cancels a payment that isn't confirmed (sent by mistake, or never sent). */
  app.delete('/api/payments/:id', async (req): Promise<{ payment: PaymentInfo }> => {
    const { user } = requireAuth(req);
    const { payment, trip } = seePayment(user, params(req).id);
    if (payment.payer_id !== user.id) throw forbidden('Only the person who paid can cancel it.');
    if (payment.status === 'cancelled') return info(user, payment.id);
    if (payment.status === 'confirmed') {
      const name = usersById(s.db).get(payment.recipient_id)?.nickname ?? 'They';
      throw conflict(`${name} already tapped Got it. Ask them to undo it if it’s wrong.`);
    }
    const now = s.now();
    tx(s.db, () => {
      setStatus(payment.id, 'cancelled', now);
      logParts(story(payment.id), user.id, 'cancelled', now);
    });
    changed(trip.id);
    return info(user, payment.id);
  });
}
