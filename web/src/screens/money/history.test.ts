import { describe, expect, it } from 'vitest';
import type { MoneyEvent, MoneyEventType, PersonLite } from '@dg/shared/client';
import { eventDetail, eventText, foldText, historyDays, paymentStates } from './history';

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
    expect(states.get('a')).toBe('confirmed');
    expect(states.get('b')).toBe('waiting');
    expect(states.get('c')).toBe('cancelled');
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
