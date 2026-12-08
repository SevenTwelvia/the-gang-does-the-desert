import { describe, expect, it } from 'vitest';
import type { MoneyEvent, MoneyEventType, PersonLite } from '@dg/shared/client';
import {
  confirmedState,
  eventDetail,
  eventText,
  foldText,
  historyDays,
  paymentPart,
  paymentStates,
  undoableConfirms,
} from './history';

const person = (nickname: string): PersonLite => ({
  id: nickname.toLowerCase(),
  nickname,
  firstName: nickname,
  lastName: 'X',
  color: '#bf5522',
  avatarUrl: null,
  kind: 'member',
});

const TZ = 'America/Los_Angeles';
// Mon, Jan 17 2028, 9:12 AM in camp's time zone.
const NOW = Date.UTC(2028, 0, 17, 17, 12);
const HOUR = 60 * 60 * 1000;

let n = 0;
function ev(
  type: MoneyEventType,
  at: number,
  over: Partial<MoneyEvent> & { by?: string } = {},
): MoneyEvent {
  const { by = 'Sandy', ...rest } = over;
  return {
    id: `e${++n}`,
    at,
    actor: person(by),
    type,
    pool: { id: 'p1', name: 'Firewood' },
    paymentId: null,
    data: {},
    private: false,
    canRestore: false,
    ...rest,
  };
}

describe('the change history', () => {
  it('splits entries into days at camp, today first', () => {
    const days = historyDays(
      [ev('pledged', NOW - HOUR), ev('pledged', NOW - 20 * HOUR), ev('opted_in', NOW - 50 * HOUR)],
      TZ,
      NOW,
    );
    expect(days.map((d) => d.label)).toEqual(['Today · Mon, Jan 17', 'Sun, Jan 16', 'Sat, Jan 15']);
  });

  it('folds three or more alike entries on one pool into one line', () => {
    const paid = ['Sandy', 'Chef', 'Rattler', 'Sunny'].map((by, i) =>
      ev('paid', NOW - HOUR - i * 60_000, { by }),
    );
    const [day] = historyDays([ev('pledged', NOW - 10 * 60_000), ...paid], TZ, NOW);
    expect(day!.items).toHaveLength(2);
    const fold = day!.items[1]!;
    expect(fold.kind).toBe('many');
    if (fold.kind === 'many') {
      expect(fold.events).toHaveLength(4);
      expect(fold.text).toBe('Sandy and 3 others say they paid');
    }
  });

  it('keeps short runs, other pools and private entries apart', () => {
    const other = { pool: { id: 'p2', name: 'Trophy fund' } };
    const [day] = historyDays(
      [
        ev('paid', NOW - 1000),
        ev('paid', NOW - 2000),
        ev('paid', NOW - 3000, other),
        ev('disputed', NOW - 4000, { private: true }),
        ev('disputed', NOW - 5000, { private: true }),
        ev('disputed', NOW - 6000, { private: true }),
      ],
      TZ,
      NOW,
    );
    expect(day!.items.every((i) => i.kind === 'one')).toBe(true);
    expect(day!.items).toHaveLength(6);
  });

  it('says one person did it several times', () => {
    const events = [1, 2, 3].map((i) => ev('confirmed', NOW - i * 1000, { by: 'Big Mike' }));
    expect(foldText(events)).toBe('Big Mike confirmed 3 payments');
  });

  it('shows where each payment stands from its newest entry', () => {
    const states = paymentStates([
      ev('confirmed', NOW, { paymentId: 'a' }),
      ev('paid', NOW - 1000, { paymentId: 'a' }),
      ev('paid', NOW - 2000, { paymentId: 'b' }),
      ev('cancelled', NOW - 500, { paymentId: 'c' }),
    ]);
    const on = (paymentId: string) => paymentPart({ paymentId, pool: { id: 'p1', name: 'X' } });
    expect(states.get(on('a'))).toBe('confirmed');
    expect(states.get(on('b'))).toBe('waiting');
    expect(states.get(on('c'))).toBe('cancelled');
  });

  it('keeps a payment going on its other pools when one pool is deleted', () => {
    const ice = { pool: { id: 'p2', name: 'Ice' } };
    const deleted = { paymentId: 'a', by: 'Dusty', data: { cents: 1000, reason: 'pool_deleted' } };
    const events = [
      ev('cancelled', NOW, { ...ice, ...deleted }),
      ev('paid', NOW - HOUR, { paymentId: 'a', data: { cents: 3000 } }),
      ev('paid', NOW - HOUR, { ...ice, paymentId: 'a', data: { cents: 1000 } }),
    ];
    const states = paymentStates(events);
    expect(states.get(paymentPart(events[1]!))).toBe('waiting');
    expect(states.get(paymentPart(events[0]!))).toBe('cancelled');
    // Then Received, for what's left: it can be undone.
    const got = ev('confirmed', NOW + HOUR, {
      paymentId: 'a',
      by: 'Big Mike',
      data: { cents: 3000, kind: 'pay', payer: 'Sandy' },
    });
    expect([...undoableConfirms([got, ...events], 'big mike').keys()]).toEqual([got.id]);
  });

  it('says a deleted pool cancelled the payments, not the person who deleted it', () => {
    const events = [1, 2, 3].map((i) =>
      ev('cancelled', NOW - i, { by: 'Dusty', data: { reason: 'pool_deleted' } }),
    );
    expect(foldText(events)).toBe('3 payments were cancelled when Dusty deleted the pool');
    const own = [1, 2, 3].map((i) => ev('cancelled', NOW - i, { by: 'Sandy' }));
    expect(foldText(own)).toBe('Sandy cancelled 3 payments');
  });

  it('says "you" when the money came to the viewer', () => {
    const e = ev('paid', NOW, {
      by: 'Jess',
      data: { cents: 1000, kind: 'pay', payer: 'Jess', recipient: 'Dusty' },
    });
    expect(eventText(e, 'Dusty')).toBe('Jess says they paid you $10');
    expect(eventText(e, 'Chef')).toBe('Jess says they paid Dusty $10');
  });

  it('spells out edits other than a goal change', () => {
    const e = ev('pool_edited', NOW, {
      data: { changes: [{ field: 'Name', from: 'Firewood', to: 'Firewood & kindling' }] },
    });
    expect(eventDetail(e)).toBe('Name: Firewood → Firewood & kindling');
    const goal = ev('pool_edited', NOW, {
      data: { changes: [{ field: 'Goal', from: '$200', to: '$240' }] },
    });
    expect(eventDetail(goal)).toBeNull();
  });
});

describe('undoing a confirmation from the history', () => {
  const MIKE = 'big mike';
  const gotIt = (at: number, over: Partial<MoneyEvent> & { by?: string } = {}) =>
    ev('confirmed', at, {
      by: 'Big Mike',
      paymentId: 'a',
      data: { cents: 2500, total: 2500, kind: 'pay', payer: 'Sandy', recipient: 'Big Mike' },
      ...over,
    });

  it('offers it on the viewer’s own Received that still stands', () => {
    const got = gotIt(NOW);
    const undo = undoableConfirms([got, ev('paid', NOW - HOUR, { paymentId: 'a' })], MIKE);
    expect([...undo.entries()]).toEqual([
      [
        got.id,
        {
          paymentId: 'a',
          cents: 2500,
          severalPools: false,
          payer: 'Sandy',
          refund: false,
          counted: false,
          recorded: false,
          otherRecipient: null,
        },
      ],
    ]);
    // Only the person paid can take it back.
    expect(undoableConfirms([got], 'sandy').size).toBe(0);
  });

  it('doesn’t offer it once the Received was undone', () => {
    const events = [ev('unconfirmed', NOW, { by: 'Big Mike', paymentId: 'a' }), gotIt(NOW - HOUR)];
    expect(undoableConfirms(events, MIKE).size).toBe(0);
  });

  it('offers it on the newest Received after confirming again', () => {
    const again = gotIt(NOW);
    const events = [
      again,
      ev('unconfirmed', NOW - 1000, { by: 'Big Mike', paymentId: 'a' }),
      gotIt(NOW - 2000),
    ];
    const undo = undoableConfirms(events, MIKE);
    expect([...undo.keys()]).toEqual([again.id]);
    expect(undo.get(again.id)?.cents).toBe(2500);
  });

  it('takes back the whole of a payment over several pools', () => {
    const part = { kind: 'pay', payer: 'Sandy', recipient: 'Big Mike', total: 3831 };
    const first = gotIt(NOW, { data: { ...part, cents: 2500 } });
    const second = gotIt(NOW, {
      pool: { id: 'p2', name: 'Kitchen' },
      data: { ...part, cents: 1331 },
    });
    const whole = {
      paymentId: 'a',
      cents: 3831,
      severalPools: true,
      payer: 'Sandy',
      refund: false,
      counted: false,
      recorded: false,
      otherRecipient: null,
    };
    expect([...undoableConfirms([first, second], MIKE).entries()]).toEqual([[first.id, whole]]);
    // One pool's history has only its own part, and still says what the Undo takes back.
    expect([...undoableConfirms([second], MIKE).entries()]).toEqual([[second.id, whole]]);
    expect([...undoableConfirms([first], MIKE).entries()]).toEqual([[first.id, whole]]);
  });

  it('adds up the parts of entries logged without the whole amount', () => {
    const part = { kind: 'pay', payer: 'Sandy', recipient: 'Big Mike' };
    const first = gotIt(NOW, { data: { ...part, cents: 2500 } });
    const second = gotIt(NOW, {
      pool: { id: 'p2', name: 'Kitchen' },
      data: { ...part, cents: 1331 },
    });
    expect([...undoableConfirms([first, second], MIKE).entries()]).toEqual([
      [
        first.id,
        {
          paymentId: 'a',
          cents: 3831,
          severalPools: true,
          payer: 'Sandy',
          refund: false,
          counted: false,
          recorded: false,
          otherRecipient: null,
        },
      ],
    ]);
  });

  it('says when it was a refund', () => {
    const got = gotIt(NOW, {
      by: 'Sandy',
      data: { cents: 500, total: 500, kind: 'refund', payer: 'Big Mike', recipient: 'Sandy' },
    });
    expect(undoableConfirms([got], 'sandy').get(got.id)).toEqual({
      paymentId: 'a',
      cents: 500,
      severalPools: false,
      payer: 'Big Mike',
      refund: true,
      counted: false,
      recorded: false,
      otherRecipient: null,
    });
  });

  it('is offered to the person paid on a refund that counted without being confirmed', () => {
    // Logged by the collector who sent it while Jess couldn't open the trip; she can again.
    const JESS = 'jess';
    const counted = gotIt(NOW, {
      by: 'Big Mike',
      data: {
        cents: 3000,
        total: 3000,
        kind: 'refund',
        payer: 'Big Mike',
        recipient: 'Jess',
        recipientId: JESS,
        reason: 'no_access',
      },
    });
    const events = [counted, ev('paid', NOW, { by: 'Big Mike', paymentId: 'a' })];
    expect([...undoableConfirms(events, JESS).values()]).toEqual([
      {
        paymentId: 'a',
        cents: 3000,
        severalPools: false,
        payer: 'Big Mike',
        refund: true,
        counted: true,
        recorded: false,
        otherRecipient: null,
      },
    ]);
    // Not to the collector who sent it.
    expect(undoableConfirms(events, MIKE).size).toBe(0);
    // An ordinary Received logged with whose it is works the same as one without.
    const got = gotIt(NOW, {
      data: { cents: 500, total: 500, kind: 'pay', payer: 'Sandy', recipientId: MIKE },
    });
    expect(undoableConfirms([got], MIKE).get(got.id)).toMatchObject({ counted: false });
    expect(undoableConfirms([got], 'sandy').size).toBe(0);
  });

  it('isn’t offered on a refund that counted without being confirmed, logged without whose it is', () => {
    // Logged by the collector who sent it: only the person it went to could undo a confirmation.
    const counted = gotIt(NOW, {
      by: 'Big Mike',
      data: {
        cents: 3000,
        total: 3000,
        kind: 'refund',
        payer: 'Big Mike',
        recipient: 'Jess',
        reason: 'no_access',
      },
    });
    expect(
      undoableConfirms([counted, ev('paid', NOW, { by: 'Big Mike', paymentId: 'a' })], MIKE).size,
    ).toBe(0);
    // It shows as counted, not as a confirmation.
    const states = paymentStates([counted, ev('paid', NOW, { by: 'Big Mike', paymentId: 'a' })]);
    expect(states.get(paymentPart(counted))).toBe('counted');
    expect(confirmedState(counted)).toBe('counted');
    expect(confirmedState(gotIt(NOW, { by: 'Big Mike' }))).toBe('confirmed');
  });
});
