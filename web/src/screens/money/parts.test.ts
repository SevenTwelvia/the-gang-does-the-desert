import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type {
  Debt,
  PaymentInfo,
  PaymentStatus,
  PersonLite,
  PoolComment,
  PoolDetail,
  PoolPerson,
  PoolSummary,
} from '@dg/shared/client';
import { cantConfirm, didntArrive, heldWords, oweLineText } from './HomeCard';
import {
  amountText,
  commentRows,
  confirmRows,
  daysAway,
  elsewhereText,
  forgivable,
  heldText,
  lineKind,
  linesText,
  myControls,
  myLine,
  myShareState,
  PaidForYou,
  paidForMe,
  personState,
  splitDebts,
  splitText,
  stuckForMe,
  stuckPay,
  toolsNote,
  withTrip,
  withdrawQuestion,
} from './parts';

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
    expect(groups.map((g) => g.countsWhenSent)).toEqual([undefined, undefined]);
  });

  it('says when a refund counts once it’s sent (they can’t open the trip to tap Got it)', () => {
    const lines: Debt['lines'] = [
      { poolId: 'c', poolName: 'Canopy', cents: 250, payBy: null, kind: 'refund' },
    ];
    const [refund] = splitDebts([
      { person: mike, cents: 250, payHandles: {}, lines, countsWhenSent: true },
    ]);
    expect(refund).toMatchObject({ kind: 'refund', cents: 250, countsWhenSent: true });
  });

  it('says when a share waits for a new collector (theirs can’t open the trip anymore)', () => {
    const lines: Debt['lines'] = [
      { poolId: 'a', poolName: 'Firewood', cents: 2500, payBy: null, kind: 'share' },
      { poolId: 'c', poolName: 'Canopy', cents: 250, payBy: null, kind: 'refund' },
    ];
    const [share, refund] = splitDebts([
      { person: mike, cents: 2750, payHandles: {}, lines, collectorAway: true },
    ]);
    expect(share).toMatchObject({ kind: 'share', cents: 2500, collectorAway: true });
    expect(refund).not.toHaveProperty('collectorAway');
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
    const waiting = {
      ...pool().mine,
      waitingCents: 2000,
      toPayCents: 0,
      state: 'waiting' as const,
    };
    expect(myLine(pool({ mine: waiting }), 'dusty')).toBe('You paid $20 · waiting for Got it');
    // Nobody can tap Got it on it (the person paid can't open the trip anymore).
    expect(myLine(pool({ mine: { ...waiting, stuckCents: 2000 } }), 'dusty')).toBe(
      'You paid $20 · nobody can tap Got it on it',
    );
    expect(myLine(pool({ mine: { ...waiting, stuckCents: 500 } }), 'dusty')).toBe(
      'You paid $20 · waiting for Got it',
    );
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
    expect(paidForMe([ice, own], sent, [], 'dusty')).toEqual([
      { pool: ice, cents: 2000, to: 'Big Mike' },
    ]);
    // The collector's own pools never count.
    expect(paidForMe([ice], [], [], 'mike')).toEqual([]);
  });

  it('lists a payment made for the viewer that nobody can tap Got it on by itself', () => {
    const jess: PersonLite = { ...mike, id: 'jess', nickname: 'Jess', firstName: 'Jess' };
    const theo: PersonLite = { ...mike, id: 'theo', nickname: 'Theo', firstName: 'Theo' };
    const mine = { ...pool().mine, waitingCents: 2000, toPayCents: 0, state: 'waiting' as const };
    const fw = pool({ collector: jess, mine });
    const forMe: PaymentInfo = {
      id: 'pay2',
      kind: 'pay',
      payer: theo,
      recipient: jess,
      forPerson: { ...mike, id: 'sandy', nickname: 'Sandy' },
      cents: 2000,
      status: 'waiting',
      app: null,
      parts: [{ poolId: 'p1', poolName: 'Firewood', cents: 2000 }],
      createdAt: 1,
      confirmedAt: null,
      recipientAway: true,
    };
    expect(paidForMe([fw], [], [forMe], 'sandy')).toEqual([]);
    expect(stuckForMe([forMe])).toEqual([forMe]);
    const html = renderToStaticMarkup(
      createElement(PaidForYou, { items: [], stuck: stuckForMe([forMe]) }),
    );
    expect(html).toContain('$20.00 paid for you');
    expect(html).toContain('Jess can’t tap Got it on it');
    expect(html).toContain('Theo cancels it and pays whoever collects now');
    expect(html).not.toContain('waiting for Jess’s Got it');
    // One Jess can still confirm is an ordinary waiting row, named for her even after a hand-off.
    const ok = { ...forMe, recipientAway: undefined };
    const items = paidForMe([pool({ mine })], [], [ok], 'sandy');
    expect(items).toEqual([{ pool: pool({ mine }), cents: 2000, to: 'Jess' }]);
    expect(stuckForMe([ok])).toEqual([]);
    expect(renderToStaticMarkup(createElement(PaidForYou, { items }))).toContain(
      'waiting for Jess’s Got it',
    );
  });

  it('says how much of a debt is money the viewer collected for the pool', () => {
    const line = {
      poolId: 'p1',
      poolName: 'Firewood',
      cents: 6000,
      payBy: null,
      kind: 'share' as const,
      heldCents: 3000,
    };
    expect(heldWords(line)).toBe('your share + $30.00 you collected');
    expect(heldWords({ ...line, heldCents: 6000 })).toBe('$60.00 you collected');
    expect(heldWords({ ...line, heldCents: undefined })).toBeNull();
    expect(heldWords({ ...line, kind: 'refund' })).toBeNull();
    expect(lineKind(line)).toBe('your share + $30.00 you collected');
    expect(lineKind(line, new Map([['p1', pool()]]))).toBe('your pledge + $30.00 you collected');
    expect(lineKind({ ...line, heldCents: undefined })).toBe('your share');
    expect(oweLineText(line)).toBe('Firewood $60.00 (your share + $30.00 you collected)');
    expect(oweLineText({ ...line, heldCents: undefined })).toBe('Firewood $60.00');
  });

  it('carries another trip in Money links', () => {
    expect(withTrip('/money', undefined)).toBe('/money');
    expect(withTrip('/money/pools', 't1')).toBe('/money/pools?trip=t1');
    expect(withTrip('/money/history?pool=p1', 't1')).toBe('/money/history?pool=p1&trip=t1');
  });
});

function share(id: string, over: Partial<PoolPerson> = {}): PoolPerson {
  return {
    person: { ...mike, id, nickname: id },
    pledgeCents: null,
    shareCents: 0,
    paidCents: 0,
    heldCents: 0,
    waitingCents: 0,
    disputedCents: 0,
    forgivenCents: 0,
    waivedCents: 0,
    balanceCents: 0,
    isCollector: false,
    state: 'none',
    ...over,
  };
}

describe('the split line', () => {
  it('says how a split works out so far', () => {
    expect(splitText({ people: [] })).toBeNull();
    expect(splitText({ people: [share('a', { shareCents: 6000 }), share('b')] })).toBe(
      '$60.00 · 1 person so far',
    );
    const even = [2000, 2000, 2000].map((c, i) => share(`p${i}`, { shareCents: c }));
    expect(splitText({ people: even })).toBe('$20.00 each, split 3 ways');
    const odd = [1333, 1333, 1334].map((c, i) => share(`p${i}`, { shareCents: c }));
    expect(splitText({ people: odd })).toBe(
      '$13.33 each, split 3 ways · 1 pays $13.34 so it adds up',
    );
    const two = [1333, 1334, 1334].map((c, i) => share(`p${i}`, { shareCents: c }));
    expect(splitText({ people: two })).toBe(
      '$13.33 each, split 3 ways · 2 pay $13.34 so it adds up',
    );
  });
});

describe('the collector tools note', () => {
  const sandy = { id: 'sandy', nickname: 'Sandy' };
  it('names who sees the tools, with "you" for the viewer', () => {
    expect(toolsNote({ createdBy: mike, collector: mike }, 'dusty')).toBe(
      'Only Big Mike, organizers and admins see this',
    );
    expect(toolsNote({ createdBy: sandy, collector: mike }, 'dusty')).toBe(
      'Only Sandy, Big Mike, organizers and admins see this',
    );
    expect(toolsNote({ createdBy: mike, collector: dusty }, 'mike')).toBe(
      'Only you, Dusty, organizers and admins see this',
    );
    expect(toolsNote({ createdBy: sandy, collector: mike }, 'mike')).toBe(
      'Only you, Sandy, organizers and admins see this',
    );
    expect(toolsNote({ createdBy: mike, collector: mike }, 'mike')).toBe(
      'Only you, organizers and admins see this',
    );
  });
});

describe('what the viewer can do on a pool', () => {
  type ControlsPool = Parameters<typeof myControls>[0];
  const can: PoolDetail['can'] = { manage: false, join: true, forgive: false, comment: true };
  const base = pool();
  function controlsPool(over: Partial<ControlsPool> = {}): ControlsPool {
    return {
      collector: mike,
      mode: 'pledge',
      status: 'open',
      can,
      mine: base.mine,
      people: [
        share('mike', { isCollector: true, state: 'collector', shareCents: 2500 }),
        share('dusty', { shareCents: 2500, balanceCents: 2500, state: 'owes' }),
        share('sandy', { shareCents: 2500, balanceCents: 2500, state: 'owes' }),
      ],
      ...over,
    };
  }

  it('gives the collector the joining controls, never the paying ones', () => {
    // An opt-in pool added as already bought: people can still opt in.
    const c = myControls(
      controlsPool({
        mode: 'optin',
        status: 'bought',
        mine: { ...base.mine, toPayCents: 0, balanceCents: 0, state: 'collector' },
      }),
      'mike',
    );
    expect(c).toMatchObject({
      isCollector: true,
      pledge: false,
      optIn: true,
      pay: false,
      payInParts: false,
      payForSomeone: false,
      keepRefund: false,
    });
    expect(
      myControls(controlsPool({ mine: { ...base.mine, state: 'collector' } }), 'mike'),
    ).toMatchObject({
      pledge: true,
      pay: false,
    });
  });

  it('lets someone who owes pay, in parts or for someone else', () => {
    expect(myControls(controlsPool(), 'dusty')).toMatchObject({
      isCollector: false,
      pledge: true,
      optIn: false,
      pay: true,
      payInParts: true,
      payForSomeone: true,
      keepRefund: false,
      refund: 0,
    });
    // A dollar can't be split, and nobody else owes anything.
    const small = myControls(
      controlsPool({
        mine: { ...base.mine, toPayCents: 100, balanceCents: 100 },
        people: [share('mike', { isCollector: true }), share('dusty', { balanceCents: 100 })],
      }),
      'dusty',
    );
    expect(small).toMatchObject({ pay: true, payInParts: false, payForSomeone: false });
    // Someone whose payment is waiting doesn't need paying for.
    const waiting = controlsPool({
      people: [share('dusty'), share('sandy', { balanceCents: 2500, waitingCents: 2500 })],
    });
    expect(myControls(waiting, 'dusty').payForSomeone).toBe(false);
  });

  it('doesn’t offer to pay a collector who can’t open the trip anymore', () => {
    expect(myControls(controlsPool({ collectorAway: true }), 'dusty')).toMatchObject({
      pledge: true,
      pay: false,
      payInParts: false,
      payForSomeone: false,
    });
  });

  it('locks pledges once bought', () => {
    expect(myControls(controlsPool({ status: 'bought' }), 'dusty').pledge).toBe(false);
    expect(myControls(controlsPool({ can: { ...can, join: false } }), 'dusty').pledge).toBe(false);
  });

  it('offers to let the collector keep a refund only while one is owed', () => {
    const refund = { ...base.mine, balanceCents: -500, toPayCents: 0, state: 'refund' as const };
    expect(myControls(controlsPool({ mine: refund }), 'dusty')).toMatchObject({
      keepRefund: true,
      refund: 500,
      pay: false,
    });
    // The refund is sent and waiting for the viewer's Got it.
    const sent = { ...refund, waitingCents: -500 };
    expect(myControls(controlsPool({ mine: sent }), 'dusty')).toMatchObject({
      keepRefund: false,
      refund: 0,
    });
  });
});

describe('the payments to confirm', () => {
  function payment(id: string, createdAt: number, status: PaymentStatus = 'waiting'): PaymentInfo {
    return {
      id,
      kind: 'pay',
      payer: dusty,
      recipient: mike,
      forPerson: dusty,
      cents: 2500,
      status,
      app: null,
      parts: [{ poolId: 'p1', poolName: 'Firewood', cents: 2500 }],
      createdAt,
      confirmedAt: null,
    };
  }
  const rows = (payments: PaymentInfo[], confirmed: PaymentInfo[] = []) =>
    confirmRows(payments, Object.fromEntries(confirmed.map((p) => [p.id, p]))).map((r) => [
      r.p.id,
      r.status,
    ]);

  it('shows the server’s status for payments still listed', () => {
    expect(rows([payment('a', 1, 'disputed')])).toEqual([['a', 'disputed']]);
    // The payer said it was sent after all.
    expect(rows([payment('a', 1, 'waiting')])).toEqual([['a', 'waiting']]);
  });

  it('keeps payments confirmed here, in the order they were made', () => {
    const a = payment('a', 1);
    expect(rows([payment('b', 2), payment('c', 3)], [a])).toEqual([
      ['a', 'confirmed'],
      ['b', 'waiting'],
      ['c', 'waiting'],
    ]);
    // Undone on another device: it's listed again, and shown once.
    expect(rows([a, payment('b', 2)], [a])).toEqual([
      ['a', 'waiting'],
      ['b', 'waiting'],
    ]);
  });

  it('drops a payment that was cancelled', () => {
    expect(rows([payment('b', 2)])).toEqual([['b', 'waiting']]);
  });
});

describe('money an earlier collector holds', () => {
  const theo = { id: 'theo', nickname: 'Theo' };
  it('says who holds it and who it goes to', () => {
    expect(heldText(3000, theo, 'dusty')).toBe(
      'Holds $30.00 collected for this pool · passes it to Theo',
    );
    expect(heldText(3000, theo, 'theo')).toBe(
      'Holds $30.00 collected for this pool · passes it to you',
    );
  });
});

describe('where someone stands on the People tab', () => {
  const even = { mode: 'even' as const, status: 'bought' as const, boughtAt: 5, createdAt: 1 };
  const pledge = { mode: 'pledge' as const, status: 'open' as const, boughtAt: null, createdAt: 1 };
  const text = (p: typeof even | typeof pledge, over: Partial<PoolPerson>) =>
    personState(p, share('x', over)).text;

  it('counts held money in what an earlier collector has to go', () => {
    // Their own $30 share, and Marisol's $30 they took in before the hand-off.
    const held = { shareCents: 3000, heldCents: 3000, balanceCents: 6000, state: 'owes' as const };
    expect(personState(even, share('dusty', held))).toEqual({
      text: 'Not paid · $60 to go',
      amount: 3000,
    });
    // They paid their own share: what's left is the money they hold.
    expect(text(even, { ...held, paidCents: 3000, balanceCents: 3000 })).toBe(
      'Paid $30 · $30 to go',
    );
    // A pledge pool: pledged, or (with no pledge of their own) not paid.
    expect(text(pledge, { ...held, pledgeCents: 2000, shareCents: 2000, balanceCents: 5000 })).toBe(
      'Pledged · $50 to go',
    );
    expect(text(pledge, { heldCents: 3000, balanceCents: 3000, state: 'owes' })).toBe(
      'Not paid · $30 to go',
    );
    // Without held money nothing changes.
    expect(text(even, { shareCents: 3000, balanceCents: 3000, state: 'owes' })).toBe('Not paid');
    expect(
      text(pledge, { pledgeCents: 2000, shareCents: 2000, balanceCents: 2000, state: 'owes' }),
    ).toBe('Pledged');
  });

  it('shows a payment that didn’t arrive to the people involved', () => {
    const sent = {
      shareCents: 3000,
      balanceCents: 3000,
      waitingCents: 3000,
      state: 'waiting' as const,
    };
    expect(text(even, sent)).toBe('Waiting for Got it');
    expect(text(even, { ...sent, disputedCents: 3000 })).toBe(
      'Payment didn’t arrive · asked to check',
    );
    // Another payment covers it anyway.
    expect(text(even, { ...sent, waitingCents: 5000, disputedCents: 2000 })).toBe(
      'Waiting for Got it',
    );
  });

  it('shows a refund that didn’t arrive to the people involved', () => {
    // Marisol withdrew a paid $25 pledge; Dusty sent the refund, and she said it didn't arrive.
    const back = { balanceCents: -2500, waitingCents: -2500, state: 'refund' as const };
    expect(text(pledge, { ...back, disputedCents: -2500 })).toBe(
      'Refund didn’t arrive · asked to check',
    );
    // Everyone else sees it as on its way.
    expect(text(pledge, { ...back, disputedCents: 0 })).toBe('Refund sent · waiting for Got it');
    // Another refund on its way covers it anyway.
    expect(text(pledge, { ...back, waitingCents: -4000, disputedCents: -1500 })).toBe(
      'Refund sent · waiting for Got it',
    );
    // Part of it is still to send: that's what the row says.
    expect(text(pledge, { ...back, waitingCents: -1000, disputedCents: -1000 })).toBe(
      'Owed a $15.00 refund',
    );
  });

  it('keeps the other states', () => {
    expect(personState(even, share('m', { isCollector: true, shareCents: 3000 }))).toEqual({
      text: 'Collects',
      amount: 3000,
    });
    const expense = { ...even, boughtAt: 1 };
    expect(text(expense, { isCollector: true })).toBe('Bought it');
    expect(
      text(even, { shareCents: 3000, paidCents: 1000, balanceCents: 2000, state: 'owes' }),
    ).toBe('Paid $10 · $20 to go');
    expect(text(even, { state: 'paid' })).toBe('Confirmed');
    expect(text(even, { state: 'forgiven' })).toBe('Forgiven');
    expect(text(even, { balanceCents: -1000, state: 'refund' })).toBe('Owed a $10.00 refund');
    expect(text(even, { balanceCents: -1000, waitingCents: -1000, state: 'refund' })).toBe(
      'Refund sent · waiting for Got it',
    );
    expect(personState(pledge, share('x', { pledgeCents: 2500, shareCents: 2500 })).amount).toBe(
      2500,
    );
  });
});

describe('what the collector can forgive', () => {
  it('counts a payment that didn’t arrive as not sent', () => {
    const owes = { balanceCents: 3000, waitingCents: 0, disputedCents: 0 };
    expect(forgivable(owes)).toBe(3000);
    // Waiting for Got it: it may yet arrive, so it can't be forgiven.
    expect(forgivable({ ...owes, waitingCents: 3000 })).toBe(0);
    expect(forgivable({ ...owes, waitingCents: 1000 })).toBe(2000);
    // "Didn't get it": it can.
    expect(forgivable({ ...owes, waitingCents: 3000, disputedCents: 3000 })).toBe(3000);
    expect(forgivable({ ...owes, waitingCents: 4000, disputedCents: 3000 })).toBe(2000);
    // Owed a refund, or nothing at all.
    expect(forgivable({ balanceCents: -500, waitingCents: 0, disputedCents: 0 })).toBe(0);
    expect(forgivable({ balanceCents: 0, waitingCents: 0, disputedCents: 0 })).toBe(0);
  });
});

describe('comments deleted on the pool’s screen', () => {
  function comment(id: string, createdAt: number): PoolComment {
    return { id, author: dusty, body: `Comment ${id}`, createdAt, canDelete: true };
  }
  const rows = (listed: PoolComment[], deleted: PoolComment[] = []) =>
    commentRows(listed, Object.fromEntries(deleted.map((c) => [c.id, c]))).map((r) => [
      r.c.id,
      r.deleted,
    ]);

  it('keeps an Undo where each deleted comment was', () => {
    const a = comment('a', 1);
    const b = comment('b', 2);
    const c = comment('c', 3);
    expect(rows([a, c])).toEqual([
      ['a', false],
      ['c', false],
    ]);
    expect(rows([a, c], [b])).toEqual([
      ['a', false],
      ['b', true],
      ['c', false],
    ]);
    // Every comment deleted: the placeholders stay.
    expect(rows([], [a, b])).toEqual([
      ['a', true],
      ['b', true],
    ]);
  });

  it('shows a comment restored elsewhere as itself, once', () => {
    const a = comment('a', 1);
    expect(rows([a, comment('b', 2)], [a])).toEqual([
      ['a', false],
      ['b', false],
    ]);
  });
});

describe('other trips at the bottom of My to-do', () => {
  const none = { oweCents: 0, owedCents: 0, toConfirm: 0, toCheck: 0, stuck: 0 };
  it('says what’s left there: debts, payments to confirm and payments to check', () => {
    expect(elsewhereText({ ...none, oweCents: 2100 })).toBe('You owe $21.00');
    expect(elsewhereText({ ...none, oweCents: 2100, owedCents: 500 })).toBe(
      'You owe $21.00 · you’re owed $5.00',
    );
    expect(elsewhereText({ ...none, owedCents: 500 })).toBe('You’re owed $5.00');
    expect(elsewhereText({ ...none, toConfirm: 2 })).toBe('2 payments to confirm');
    expect(elsewhereText({ ...none, toCheck: 1 })).toBe('A payment didn’t arrive');
    expect(elsewhereText({ ...none, oweCents: 2100, toConfirm: 1, toCheck: 2 })).toBe(
      'You owe $21.00 · 1 payment to confirm · 2 payments didn’t arrive',
    );
  });

  it('counts payments that didn’t arrive', () => {
    expect(didntArrive(1)).toBe('A payment didn’t arrive');
    expect(didntArrive(3)).toBe('3 payments didn’t arrive');
  });

  it('counts the viewer’s payments nobody can tap Got it on', () => {
    expect(cantConfirm(1)).toBe('A payment can’t be confirmed');
    expect(cantConfirm(2)).toBe('2 payments can’t be confirmed');
    expect(elsewhereText({ ...none, stuck: 1 })).toBe('A payment can’t be confirmed');
    expect(elsewhereText({ ...none, toCheck: 1, stuck: 2 })).toBe(
      'A payment didn’t arrive · 2 payments can’t be confirmed',
    );
  });
});

describe('the viewer’s own card on a pool', () => {
  type CardPool = Parameters<typeof myShareState>[0];
  const sandy: PersonLite = { ...mike, id: 'sandy', nickname: 'Sandy' };
  const theo: PersonLite = { ...mike, id: 'theo', nickname: 'Theo' };
  const mine = pool().mine;
  function payment(over: Partial<PaymentInfo> = {}): PaymentInfo {
    return {
      id: 'pay1',
      kind: 'pay',
      payer: sandy,
      recipient: mike,
      forPerson: sandy,
      cents: 3000,
      status: 'disputed',
      app: null,
      parts: [{ poolId: 'p1', poolName: 'Firewood', cents: 3000 }],
      createdAt: 1,
      confirmedAt: null,
      ...over,
    };
  }
  /** Firewood, which Big Mike collects, as Sandy sees it. */
  function card(me: Partial<PoolPerson>, payments: PaymentInfo[] = []): CardPool {
    const row = share('sandy', { shareCents: 3000, ...me });
    return {
      id: 'p1',
      collector: mike,
      mine: {
        ...mine,
        shareCents: row.shareCents,
        balanceCents: row.balanceCents,
        waitingCents: row.waitingCents,
        toPayCents: Math.max(0, row.balanceCents - Math.max(0, row.waitingCents)),
        state: row.state,
      },
      people: [share('mike', { isCollector: true, state: 'collector' }), row],
      payments,
    };
  }
  const sent = { balanceCents: 3000, waitingCents: 3000, state: 'waiting' as const };

  it('says what’s left to pay, and what’s waiting for Got it', () => {
    expect(myShareState(card({ balanceCents: 3000, state: 'owes' }), 'sandy')).toBe('not paid yet');
    expect(
      myShareState(card({ paidCents: 1000, balanceCents: 2000, state: 'owes' }), 'sandy'),
    ).toBe('$20.00 left to pay');
    expect(myShareState(card(sent, [payment({ status: 'waiting' })]), 'sandy')).toBe(
      '$30.00 waiting for Big Mike’s Got it',
    );
    expect(myShareState(card({ paidCents: 3000, state: 'paid' }), 'sandy')).toBe(
      'paid · confirmed',
    );
    expect(myShareState(card({ forgivenCents: 3000, state: 'forgiven' }), 'sandy')).toBe(
      'Big Mike forgave it',
    );
  });

  it('doesn’t call a payment that didn’t arrive waiting', () => {
    const asked = card({ ...sent, disputedCents: 3000 }, [payment()]);
    expect(myShareState(asked, 'sandy')).toBe('Big Mike didn’t get your payment');
    // Two of them.
    const two = [payment(), payment({ id: 'pay2', cents: 1000 })];
    expect(myShareState(card({ ...sent, disputedCents: 3000 }, two), 'sandy')).toBe(
      'Big Mike didn’t get 2 of your payments',
    );
    // Someone else paid for her: they're the one asked to check.
    const forHer = card({ ...sent, disputedCents: 3000 }, [payment({ payer: theo })]);
    expect(myShareState(forHer, 'sandy')).toBe('Big Mike didn’t get Theo’s payment for you');
    // Another payment that's on its way covers it anyway.
    const covered = card({ ...sent, waitingCents: 5000, disputedCents: 2000 }, [payment()]);
    expect(myShareState(covered, 'sandy')).toBe('$50.00 waiting for Big Mike’s Got it');
  });

  it('says when the viewer said a refund didn’t arrive', () => {
    const owed = { paidCents: 5000, balanceCents: -2000, state: 'refund' as const };
    expect(myShareState(card(owed), 'sandy')).toBe('Big Mike owes you a $20.00 refund');
    const back = payment({
      kind: 'refund',
      payer: mike,
      recipient: sandy,
      status: 'waiting',
      cents: 2000,
    });
    expect(myShareState(card({ ...owed, waitingCents: -2000 }, [back]), 'sandy')).toBe(
      'your refund is waiting for your Got it',
    );
    const notThere = card({ ...owed, waitingCents: -2000, disputedCents: -2000 }, [
      { ...back, status: 'disputed' },
    ]);
    expect(myShareState(notThere, 'sandy')).toBe('you told Big Mike the refund didn’t arrive');
  });

  it('says when nobody can tap Got it on a payment: the person paid can’t open the trip', () => {
    // Waiting, or marked "Didn't get it" before they lost the trip: either way it can't count.
    const away = payment({ status: 'waiting', recipientAway: true });
    expect(myShareState(card(sent, [away]), 'sandy')).toBe(
      'Big Mike can’t tap Got it on your payment',
    );
    const asked = card({ ...sent, disputedCents: 3000 }, [{ ...away, status: 'disputed' }]);
    expect(myShareState(asked, 'sandy')).toBe('Big Mike can’t tap Got it on your payment');
    // Someone else's for her; and two people who can't.
    const forHer = card(sent, [{ ...away, payer: theo }]);
    expect(myShareState(forHer, 'sandy')).toBe('Big Mike can’t tap Got it on a payment for you');
    const two = card(sent, [away, { ...away, id: 'pay2', recipient: theo }]);
    expect(myShareState(two, 'sandy')).toBe('nobody can tap Got it on your payment');
    // A refund to someone away counts once it's sent, so it's never stuck.
    expect(stuckPay(away)).toBe(true);
    expect(stuckPay({ ...away, kind: 'refund' })).toBe(false);
    expect(stuckPay(payment({ status: 'waiting' }))).toBe(false);
  });
});

describe('withdrawing a pledge', () => {
  const firewood = { buyOn: '2028-01-21', collector: mike, mine: pool().mine };

  it('says until when, with "you" for the collector’s own pledge', () => {
    expect(withdrawQuestion(firewood, 'sandy')).toBe(
      'Withdraw your $25 pledge? You can pledge again until Big Mike buys on Fri, Jan 21.',
    );
    expect(withdrawQuestion(firewood, 'mike')).toBe(
      'Withdraw your $25 pledge? You can pledge again until you buy on Fri, Jan 21.',
    );
    expect(withdrawQuestion({ ...firewood, buyOn: null }, 'mike')).toBe(
      'Withdraw your $25 pledge? You can pledge again until it’s bought.',
    );
  });
});
