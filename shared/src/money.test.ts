import { describe, expect, it } from 'vitest';
import {
  allocatePayment,
  checkLink,
  csvCell,
  formatMoney,
  moneyEventText,
  parseMoney,
  payLinks,
  poolMath,
  splitEven,
  splitProportional,
  toPay,
  toRefund,
  type PoolMathInput,
} from './money';

const base: PoolMathInput = {
  mode: 'even',
  status: 'open',
  goalCents: 0,
  finalCents: null,
  collectorId: 'mike',
  participants: [],
  paid: {},
  waiting: {},
  forgiven: {},
  waived: {},
};

describe('amounts', () => {
  it('formats and reads dollars', () => {
    expect(formatMoney(1331)).toBe('$13.31');
    expect(formatMoney(2500)).toBe('$25.00');
    expect(formatMoney(2500, { short: true })).toBe('$25');
    expect(formatMoney(107600, { short: true })).toBe('$1,076');
    expect(formatMoney(-104)).toBe('-$1.04');
    expect(parseMoney('12')).toBe(1200);
    expect(parseMoney('12.5')).toBe(1250);
    expect(parseMoney('$1,076.00')).toBe(107600);
    expect(parseMoney('.5')).toBe(50);
    expect(parseMoney('12.345')).toBeNull();
    expect(parseMoney('-3')).toBeNull();
    expect(parseMoney('abc')).toBeNull();
  });

  it('splits exactly, extra cents to the first people', () => {
    // The camp kitchen run: $186.40 among 14, six people pay $13.32.
    const s = splitEven(18640, 14);
    expect(s.reduce((a, b) => a + b, 0)).toBe(18640);
    expect(s.filter((c) => c === 1332)).toHaveLength(6);
    expect(s.slice(0, 6).every((c) => c === 1332)).toBe(true);
    expect(splitEven(100, 0)).toEqual([]);
    const p = splitProportional(1000, [300, 300, 300]);
    expect(p).toEqual([334, 333, 333]);
    expect(splitProportional(23600, [2500, 3000, 1500]).reduce((a, b) => a + b, 0)).toBe(23600);
  });
});

describe('poolMath', () => {
  it('an already-bought even split: the buyer’s share counts as paid', () => {
    const m = poolMath({
      ...base,
      status: 'bought',
      goalCents: 18640,
      finalCents: 18640,
      participants: ['mike', 'dusty', 'chef', 'sandy'].map((userId) => ({ userId })),
      paid: { sandy: 4660 },
      waiting: { chef: 4660 },
    });
    expect(m.people.map((p) => [p.userId, p.shareCents, p.balanceCents, p.state])).toEqual([
      ['mike', 4660, 0, 'collector'],
      ['dusty', 4660, 4660, 'owes'],
      ['chef', 4660, 4660, 'waiting'],
      ['sandy', 4660, 0, 'paid'],
    ]);
    expect(m.totals).toMatchObject({
      targetCents: 18640,
      paidCents: 9320,
      waitingCents: 4660,
      paidCount: 1,
      payerCount: 3,
      peopleCount: 4,
    });
  });

  it('pledges above the final cost shrink in proportion; overpayers are owed refunds', () => {
    const m = poolMath({
      ...base,
      mode: 'pledge',
      status: 'bought',
      goalCents: 24000,
      finalCents: 20000,
      participants: [
        { userId: 'a', pledgeCents: 15000 },
        { userId: 'b', pledgeCents: 10000 },
      ],
      paid: { a: 15000 },
    });
    expect(m.people.map((p) => [p.userId, p.shareCents, p.balanceCents, p.state])).toEqual([
      ['a', 12000, -3000, 'refund'],
      ['b', 8000, 8000, 'owes'],
    ]);
    expect(m.totals.pledgedCents).toBe(25000);
  });

  it('pledges short of the final cost stay as pledged; the collector covers the gap', () => {
    const m = poolMath({
      ...base,
      mode: 'pledge',
      status: 'bought',
      goalCents: 24000,
      finalCents: 24000,
      participants: [{ userId: 'a', pledgeCents: 5000 }],
    });
    expect(m.people[0]!.shareCents).toBe(5000);
    expect(m.totals.shortCents).toBe(19000);
  });

  it('someone who paid but left the split is owed it back; forgiven debts settle', () => {
    const m = poolMath({
      ...base,
      goalCents: 3000,
      participants: [{ userId: 'a' }, { userId: 'b' }],
      paid: { gone: 1500 },
      forgiven: { b: 1500 },
    });
    expect(m.people.find((p) => p.userId === 'gone')).toMatchObject({
      isParticipant: false,
      balanceCents: -1500,
      state: 'refund',
    });
    expect(m.people.find((p) => p.userId === 'b')?.state).toBe('forgiven');
  });

  it('a waived refund settles it', () => {
    const m = poolMath({
      ...base,
      goalCents: 1000,
      participants: [{ userId: 'a' }],
      paid: { a: 1200 },
      waived: { a: 200 },
    });
    expect(m.people[0]).toMatchObject({ balanceCents: 0, state: 'paid' });
  });

  it('left to pay and to refund count what’s waiting', () => {
    expect(toPay(2500, 1000)).toBe(1500);
    expect(toPay(2500, 3000)).toBe(0);
    expect(toPay(-100, 0)).toBe(0);
    expect(toRefund(-300, -100)).toBe(200);
    expect(toRefund(300, 0)).toBe(0);
  });
});

describe('allocatePayment', () => {
  const lines = [
    { poolId: 'kitchen', cents: 1331, payBy: null, createdAt: 2 },
    { poolId: 'firewood', cents: 2500, payBy: '2028-01-20', createdAt: 3 },
    { poolId: 'canopy', cents: 2000, payBy: '2028-01-24', createdAt: 1 },
  ];
  it('pays the earliest pay-by date first, pools without one last', () => {
    expect(allocatePayment(3000, lines)).toEqual([
      { poolId: 'firewood', cents: 2500 },
      { poolId: 'canopy', cents: 500 },
    ]);
    expect(allocatePayment(5831, lines)?.map((p) => p.poolId)).toEqual([
      'firewood',
      'canopy',
      'kitchen',
    ]);
    expect(allocatePayment(5832, lines)).toBeNull();
  });
});

describe('pay buttons', () => {
  it('fills in the amount where the app allows, copy-only otherwise', () => {
    const links = payLinks(
      { venmo: 'bigmike-alvarez', cashapp: 'BigMikeA', zelle: '5555550142', paypal: 'a@b.co' },
      3831,
      'Firewood',
    );
    expect(links.map((l) => l.app)).toEqual(['venmo', 'cashapp', 'paypal', 'zelle']);
    expect(links[0]).toMatchObject({
      shown: '@bigmike-alvarez',
      copy: '@bigmike-alvarez',
      url: 'https://venmo.com/bigmike-alvarez?txn=pay&amount=38.31&note=Firewood',
    });
    expect(links[1]!.url).toBe('https://cash.app/$BigMikeA/38.31');
    expect(links[2]).toMatchObject({ url: null, shown: 'a•••@b.co' });
    expect(links[3]).toMatchObject({ url: null, shown: '(555) •••-0142', copy: '5555550142' });
  });
});

describe('words and checks', () => {
  it('describes history without pronouns', () => {
    const actor = {
      id: 'k',
      nickname: 'Chef',
      firstName: 'K',
      lastName: 'S',
      color: '#000000',
      avatarUrl: null,
      kind: 'member' as const,
    };
    expect(
      moneyEventText({ type: 'paid', actor, data: { cents: 1331, recipient: 'Big Mike' } }),
    ).toBe('Chef says they paid Big Mike $13.31');
    expect(
      moneyEventText({
        type: 'pool_edited',
        actor,
        data: { changes: [{ field: 'Goal', from: '$200', to: '$240' }] },
      }),
    ).toBe('Chef raised the goal $200 → $240');
    expect(
      moneyEventText({ type: 'confirmed', actor, data: { cents: 2000, payer: 'Rattler' } }),
    ).toBe('Chef confirmed Rattler’s $20');
  });

  it('accepts only web links', () => {
    expect(checkLink('mesafirewood.com/order')).toEqual({
      ok: true,
      value: 'https://mesafirewood.com/order',
    });
    expect(checkLink('javascript:alert(1)').ok).toBe(false);
    expect(checkLink('').ok).toBe(true);
  });

  it('defuses spreadsheet formulas in CSV', () => {
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell(-500)).toBe('-500');
    expect(csvCell('a,b')).toBe('"a,b"');
  });
});
