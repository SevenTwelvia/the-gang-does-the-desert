import { describe, expect, it } from 'vitest';
import type { Debt, PaymentInfo, PersonLite, PoolSummary } from '@dg/shared/client';
import { amountText, daysAway, linesText, myLine, paidForMe, splitDebts, withTrip } from './parts';

const mike: PersonLite = {
  id: 'mike',
  nickname: 'Big Mike',
  firstName: 'Mike',
  lastName: 'Alvarez',
  color: '#2e3170',
  avatarUrl: null,
  kind: 'member',
};

const dusty: PersonLite = { ...mike, id: 'dusty', nickname: 'Dusty', firstName: 'Dustin' };

function pool(over: Partial<PoolSummary> = {}): PoolSummary {
  return {
    id: 'p1',
    tripId: 't1',
    name: 'Firewood',
    mode: 'pledge',
    status: 'open',
    collector: mike,
    goalCents: 24000,
    finalCents: null,
    payBy: '2028-01-20',
    buyOn: '2028-01-21',
    totals: {
      targetCents: 24000,
      pledgedCents: 23000,
      paidCents: 13000,
      waitingCents: 3000,
      peopleCount: 11,
      paidCount: 6,
      payerCount: 10,
      shortCents: 0,
    },
    mine: {
      inPool: true,
      pledgeCents: 2500,
      shareCents: 2500,
      balanceCents: 2500,
      waitingCents: 0,
      toPayCents: 2500,
      state: 'owes',
    },
    toConfirmCount: 0,
    hasReceipt: false,
    createdAt: 1,
    ...over,
  };
}

describe('money helpers', () => {
  it('keeps shares and refunds to the same person as separate payments', () => {
    const debt: Debt = {
      person: mike,
      cents: 4081,
      payHandles: { venmo: 'bigmike' },
      lines: [
        { poolId: 'a', poolName: 'Firewood', cents: 2500, payBy: null, kind: 'share' },
        { poolId: 'b', poolName: 'Kitchen', cents: 1331, payBy: null, kind: 'share' },
        { poolId: 'c', poolName: 'Canopy', cents: 250, payBy: null, kind: 'refund' },
      ],
    };
    const groups = splitDebts([debt]);
    expect(groups.map((g) => [g.kind, g.cents])).toEqual([
      ['share', 3831],
      ['refund', 250],
    ]);
    expect(linesText(groups[0]!.lines)).toBe('Firewood $25 + Kitchen $13.31');
    expect(linesText(groups[0]!.lines, { exact: true })).toBe('Firewood $25.00 + Kitchen $13.31');
  });

  it('counts days to a camp date', () => {
    expect(daysAway('2028-01-20', '2028-01-17')).toEqual({ text: 'in 3 days', late: false });
    expect(daysAway('2028-01-17', '2028-01-17').text).toBe('today');
    expect(daysAway('2028-01-18', '2028-01-17').text).toBe('tomorrow');
    expect(daysAway('2028-01-15', '2028-01-17')).toEqual({ text: '2 days ago', late: true });
  });

  it('says where the viewer stands in a pool', () => {
    expect(myLine(pool(), 'dusty')).toBe('You pledged $25 · due Jan 20');
    expect(myLine(pool({ mode: 'even', status: 'bought' }), 'dusty')).toBe(
      'You owe Big Mike $25.00',
    );
    expect(myLine(pool({ mode: 'optin' }), 'dusty')).toBe('You’re in · you owe $25');
    expect(myLine(pool({ toConfirmCount: 2 }), 'mike')).toBe('You collect · 2 to confirm');
  });

  it('writes amounts the way people type them', () => {
    expect(amountText(2500)).toBe('25');
    expect(amountText(1331)).toBe('13.31');
    expect(amountText(1050)).toBe('10.50');
  });

  it('finds shares someone else paid for the viewer', () => {
    const waiting = {
      ...pool().mine,
      waitingCents: 2000,
      toPayCents: 0,
      state: 'waiting' as const,
    };
    const ice = pool({ id: 'ice', name: 'Ice', mine: waiting });
    const own = pool({ id: 'own', mine: { ...waiting, waitingCents: 1000 } });
    const sent: PaymentInfo[] = [
      {
        id: 'pay1',
        kind: 'pay',
        payer: dusty,
        recipient: mike,
        forPerson: dusty,
        cents: 1000,
        status: 'waiting',
        app: null,
        parts: [{ poolId: 'own', poolName: 'Firewood', cents: 1000 }],
        createdAt: 1,
        confirmedAt: null,
      },
    ];
    expect(paidForMe([ice, own], sent, 'dusty')).toEqual([{ pool: ice, cents: 2000 }]);
    // The collector's own pools never count.
    expect(paidForMe([ice], [], 'mike')).toEqual([]);
  });

  it('carries another trip in Money links', () => {
    expect(withTrip('/money', undefined)).toBe('/money');
    expect(withTrip('/money/pools', 't1')).toBe('/money/pools?trip=t1');
    expect(withTrip('/money/history?pool=p1', 't1')).toBe('/money/history?pool=p1&trip=t1');
  });
});
