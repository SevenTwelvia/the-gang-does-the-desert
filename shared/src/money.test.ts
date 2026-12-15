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
  splitOptIn,
  splitProportional,
  toPay,
  toRefund,
  type MoneyEventType,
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

  it('splits opt-ins: amounts set are paid, the rest goes evenly to the others', () => {
    expect(splitOptIn(10_000, [null, 2000, null])).toEqual([4000, 2000, 4000]);
    expect(splitOptIn(10_001, [null, 2000, null])).toEqual([4001, 2000, 4000]);
    expect(splitOptIn(10_000, [null, null, null])).toEqual([3334, 3333, 3333]);
    // Nobody to take the rest, or more set than it costs: the amounts set scale to fit.
    expect(splitOptIn(9000, [2000, 4000])).toEqual([3000, 6000]);
    expect(splitOptIn(3000, [null, 2000, 4000])).toEqual([0, 1000, 2000]);
    expect(splitOptIn(5000, [null, 5000])).toEqual([0, 5000]);
    expect(splitOptIn(5000, [])).toEqual([]);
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

  it('pledge pools have no goal: each owes their pledge, and the total is what was pledged', () => {
    const m = poolMath({
      ...base,
      mode: 'pledge',
      status: 'bought',
      goalCents: 0,
      finalCents: 25000,
      participants: [
        { userId: 'a', pledgeCents: 15000 },
        { userId: 'b', pledgeCents: 10000 },
      ],
      paid: { a: 15000 },
    });
    expect(m.people.map((p) => [p.userId, p.shareCents, p.balanceCents, p.state])).toEqual([
      ['a', 15000, 0, 'paid'],
      ['b', 10000, 10000, 'owes'],
    ]);
    expect(m.totals).toMatchObject({ targetCents: 25000, pledgedCents: 25000 });
  });

  it('an old goal or final cost on a pledge pool is ignored: the pledges are the total', () => {
    const m = poolMath({
      ...base,
      mode: 'pledge',
      status: 'bought',
      goalCents: 24000,
      finalCents: 24000,
      participants: [{ userId: 'a', pledgeCents: 5000 }],
    });
    expect(m.people[0]!.shareCents).toBe(5000);
    expect(m.totals.targetCents).toBe(5000);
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

  it('forgiving only lowers a debt and Keep it only lowers a refund (D1)', () => {
    const one = { ...base, goalCents: 1000, participants: [{ userId: 'a' }] };
    // Forgiven $30 when the share later drops to $10: settled, not a $20 refund.
    expect(poolMath({ ...one, forgiven: { a: 3000 } }).people[0]).toMatchObject({
      balanceCents: 0,
      forgivenCents: 1000,
      state: 'forgiven',
    });
    // Forgiven, then left the split: nothing owed either way.
    expect(
      poolMath({ ...one, forgiven: { gone: 3000 } }).people.find((p) => p.userId === 'gone'),
    ).toMatchObject({ balanceCents: 0, forgivenCents: 0, state: 'none' });
    // Kept a $10 refund, then the share went up $5: settled, not a $5 debt.
    expect(
      poolMath({ ...one, goalCents: 5500, paid: { a: 6000 }, waived: { a: 1000 } }).people[0],
    ).toMatchObject({ balanceCents: 0, waivedCents: 500, state: 'paid' });
    // Kept a refund, then the share went up past what was paid: owes the difference only.
    expect(poolMath({ ...one, goalCents: 5000, waived: { a: 1000 } }).people[0]).toMatchObject({
      balanceCents: 5000,
      waivedCents: 0,
      state: 'owes',
    });
    // What still applies keeps working as before.
    expect(poolMath({ ...one, goalCents: 3000, forgiven: { a: 1000 } }).people[0]).toMatchObject({
      balanceCents: 2000,
      forgivenCents: 1000,
      state: 'owes',
    });
  });

  it('an earlier collector owes on the money they took in (D3)', () => {
    const fw = {
      ...base,
      goalCents: 9000,
      collectorId: 'theo',
      participants: ['dustin', 'mari', 'theo'].map((userId) => ({ userId })),
    };
    // Mari paid Dustin $30 before he handed collecting to Theo.
    let m = poolMath({ ...fw, paid: { mari: 3000 }, held: { dustin: 3000 } });
    const of = (id: string) => m.people.find((p) => p.userId === id)!;
    expect(of('dustin')).toMatchObject({
      paidCents: 0,
      heldCents: 3000,
      balanceCents: 6000,
      state: 'owes',
    });
    expect(of('mari')).toMatchObject({ paidCents: 3000, heldCents: 0, balanceCents: 0 });
    // Only Theo's own share has reached Theo.
    expect(m.totals).toMatchObject({ paidCents: 3000, paidCount: 1, payerCount: 2 });
    // Dustin passes on $40: his own $30 first, so $20 of Mari's is still with him.
    m = poolMath({ ...fw, paid: { mari: 3000, dustin: 4000 }, held: { dustin: 3000 } });
    expect(of('dustin')).toMatchObject({ paidCents: 3000, heldCents: 2000, balanceCents: 2000 });
    expect(m.totals.paidCents).toBe(7000);
    // All of it: nothing is counted twice.
    m = poolMath({ ...fw, paid: { mari: 3000, dustin: 6000 }, held: { dustin: 3000 } });
    expect(of('dustin')).toMatchObject({
      paidCents: 3000,
      heldCents: 0,
      balanceCents: 0,
      state: 'paid',
    });
    expect(m.totals).toMatchObject({ paidCents: 9000, paidCount: 2 });
    // The new collector forgave it (it went on the purchase): nothing held is owed any more.
    m = poolMath({
      ...fw,
      paid: { mari: 3000 },
      held: { dustin: 3000 },
      forgiven: { dustin: 6000 },
    });
    expect(of('dustin')).toMatchObject({ heldCents: 0, balanceCents: 0, state: 'forgiven' });
    // Someone who left the split while an earlier collector holds their money: owed it back.
    m = poolMath({
      ...fw,
      participants: [{ userId: 'dustin' }, { userId: 'theo' }],
      paid: { mari: 3000 },
      held: { dustin: 3000 },
    });
    expect(of('mari')).toMatchObject({ balanceCents: -3000, state: 'refund' });
    expect(of('dustin')).toMatchObject({ heldCents: 3000, balanceCents: 7500 });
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
      {
        venmo: 'bigmike-alvarez',
        cashapp: 'BigMikeA',
        zelle: '5555550142',
        paypal: 'a@b.co',
        applecash: '+1 (555) 555-0199',
      },
      3831,
      'Firewood + Kitchen',
    );
    expect(links.map((l) => l.app)).toEqual(['venmo', 'cashapp', 'paypal', 'zelle', 'applecash']);
    expect(links[0]).toMatchObject({
      shown: '@bigmike-alvarez',
      copy: '@bigmike-alvarez',
      url: 'https://venmo.com/bigmike-alvarez?txn=pay&amount=38.31&note=Firewood%20%2B%20Kitchen',
      prefilled: true,
    });
    expect(links[1]).toMatchObject({
      shown: '$BigMikeA',
      copy: '$BigMikeA',
      url: 'https://cash.app/$BigMikeA/38.31',
      prefilled: true,
    });
    expect(links[2]).toMatchObject({ url: null, prefilled: false, shown: 'a•••@b.co' });
    expect(links[3]).toMatchObject({
      url: null,
      prefilled: false,
      shown: '(555) •••-0142',
      copy: '5555550142',
    });
    expect(links[4]).toMatchObject({
      url: null,
      prefilled: false,
      shown: '(555) •••-0199',
      copy: '+1 (555) 555-0199',
    });
  });

  it('normalizes pasted profile URLs and PayPal @handles into working links', () => {
    const links = payLinks(
      {
        venmo: 'https://venmo.com/u/bigmike-alvarez/',
        cashapp: 'https://cash.app/$BigMikeA/25',
        paypal: '@BigMike',
      },
      2500,
      'Camp gear',
    );
    expect(links[0]).toMatchObject({
      shown: '@bigmike-alvarez',
      copy: '@bigmike-alvarez',
      url: 'https://venmo.com/bigmike-alvarez?txn=pay&amount=25.00&note=Camp%20gear',
    });
    expect(links[1]).toMatchObject({
      shown: '$BigMikeA',
      copy: '$BigMikeA',
      url: 'https://cash.app/$BigMikeA/25.00',
    });
    expect(links[2]).toMatchObject({
      shown: 'paypal.me/BigMike',
      copy: 'BigMike',
      url: 'https://paypal.me/BigMike/25.00USD',
      prefilled: true,
    });

    const paypalFromUrl = payLinks({ paypal: 'https://www.paypal.me/BigMike/10USD' }, 1250, 'Ice');
    expect(paypalFromUrl[0]).toMatchObject({
      shown: 'paypal.me/BigMike',
      copy: 'BigMike',
      url: 'https://paypal.me/BigMike/12.50USD',
    });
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

  it('tells taking back “Not received”, pool deletions and receipts apart', () => {
    const actor = {
      id: 'm',
      nickname: 'Big Mike',
      firstName: 'M',
      lastName: 'A',
      color: '#000000',
      avatarUrl: null,
      kind: 'member' as const,
    };
    const text = (type: MoneyEventType, data: Record<string, unknown>) =>
      moneyEventText({ type, actor, data });
    expect(text('resent', { cents: 2500, payer: 'Rattler', undo: true })).toBe(
      'Big Mike took back “Not received” on Rattler’s $25',
    );
    expect(text('resent', { cents: 2500, payer: 'Rattler', undo: true, kind: 'refund' })).toBe(
      'Big Mike took back “Not received” on Rattler’s $25 refund',
    );
    expect(text('resent', { cents: 2500, payer: 'Rattler' })).toBe(
      'Big Mike says the $25 was sent',
    );
    expect(text('cancelled', { cents: 2500, payer: 'Rattler', reason: 'pool_deleted' })).toBe(
      'Rattler’s $25 payment was cancelled when Big Mike deleted the pool',
    );
    expect(
      text('cancelled', { cents: 2500, payer: 'Chef', kind: 'refund', reason: 'pool_deleted' }),
    ).toBe('Chef’s $25 refund was cancelled when Big Mike deleted the pool');
    expect(text('cancelled', { cents: 2500 })).toBe('Big Mike cancelled a $25 payment');
    // A "Not received" its payer can't answer anymore.
    expect(text('cancelled', { cents: 3000, payer: 'Theo', reason: 'no_access' })).toBe(
      'Theo’s $30 payment was cancelled · Theo can’t see this trip anymore',
    );
    expect(
      text('cancelled', { cents: 1200, payer: 'Chef', kind: 'refund', reason: 'no_access' }),
    ).toBe('Chef’s $12 refund was cancelled · Chef can’t see this trip anymore');
    // A count without being confirmed, undone by the person paid once they're back.
    expect(
      text('unconfirmed', { cents: 1200, payer: 'Chef', kind: 'refund', reason: 'no_access' }),
    ).toBe('Big Mike undid Chef’s $12 refund that counted without being confirmed');
    expect(text('unconfirmed', { cents: 1200, payer: 'Chef' })).toBe(
      'Big Mike undid Received on Chef’s $12',
    );
    expect(text('pool_created', { bought: true, goalCents: 18640, receipt: true })).toBe(
      'Big Mike added a $186.40 expense · receipt attached',
    );
    expect(text('pool_created', { mode: 'even', goalCents: 9000 })).toBe(
      'Big Mike started the pool · Even split, $90 goal',
    );
  });

  it('says when a refund counted without being confirmed, and why', () => {
    const actor = {
      id: 'm',
      nickname: 'Big Mike',
      firstName: 'M',
      lastName: 'A',
      color: '#000000',
      avatarUrl: null,
      kind: 'member' as const,
    };
    const refund = {
      cents: 3000,
      total: 3000,
      kind: 'refund',
      payer: 'Big Mike',
      recipient: 'Jess',
    };
    expect(
      moneyEventText({ type: 'confirmed', actor, data: { ...refund, reason: 'no_access' } }),
    ).toBe(
      'Big Mike’s $30 refund to Jess counts without being confirmed · Jess can’t see this trip anymore',
    );
    // Tapped by the person it went to, it reads as usual.
    expect(
      moneyEventText({ type: 'confirmed', actor: { ...actor, nickname: 'Jess' }, data: refund }),
    ).toBe('Jess confirmed a $30 refund from Big Mike');
  });

  it('accepts only web links', () => {
    expect(checkLink('mesafirewood.com/order')).toEqual({
      ok: true,
      value: 'https://mesafirewood.com/order',
    });
    expect(checkLink('javascript:alert(1)').ok).toBe(false);
    expect(checkLink('').ok).toBe(true);
  });

  it('keeps links to 500 characters as stored, not just as typed', () => {
    const tooLong = { ok: false, error: 'That link is too long.' };
    // 493 characters typed, but each é is stored as %C3%A9: 2,893 characters.
    expect(checkLink('https://a.co/' + 'é'.repeat(480))).toEqual(tooLong);
    // "https://" is added: 500 typed become 508.
    expect(checkLink('a.co/' + 'x'.repeat(495))).toEqual(tooLong);
    const fits = checkLink('a.co/' + 'x'.repeat(487));
    expect(fits.ok && fits.value.length).toBe(500);
    // What's stored passes again as it is, so a pool with a link can always be edited.
    expect(fits.ok && checkLink(fits.value)).toEqual(fits);
    expect(checkLink('https://a.co/' + 'é'.repeat(80))).toMatchObject({ ok: true });
  });

  it('defuses spreadsheet formulas in CSV', () => {
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell(-500)).toBe('-500');
    expect(csvCell('a,b')).toBe('"a,b"');
  });
});
