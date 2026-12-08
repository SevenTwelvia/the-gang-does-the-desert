import { describe, expect, it } from 'vitest';
import type { SystemPost } from '@dg/shared/client';
import { nicknamePostText } from '../PersonScreen';
import { systemLink, systemText } from './system';
import { DUSTY, MIKE, SANDY, person } from './testMessages';

const SMOKEY = person('p-smokey', 'Smokey');

describe('automatic posts', () => {
  it('words nickname changes without he or she', () => {
    const post: SystemPost = {
      type: 'nickname',
      person: SMOKEY,
      by: DUSTY,
      oldNickname: 'Smokey',
      newNickname: 'Smokey the Bear',
    };
    expect(systemText(post, MIKE.id)).toBe('Dusty changed Smokey’s nickname to Smokey the Bear');
    expect(systemText(post, SMOKEY.id)).toBe('Dusty changed your nickname to Smokey the Bear');
    expect(systemText({ ...post, by: SMOKEY }, MIKE.id)).toBe(
      'Smokey changed their nickname to Smokey the Bear',
    );
  });

  it('previews a nickname change in the nickname sheet as the chat words it', () => {
    for (const who of [SMOKEY, person('p-jess', 'Jess')]) {
      const post: SystemPost = {
        type: 'nickname',
        person: who,
        by: DUSTY,
        oldNickname: who.nickname,
        newNickname: 'Sparky',
      };
      expect(nicknamePostText(DUSTY, who, 'Sparky')).toBe(systemText(post, DUSTY.id));
    }
    expect(nicknamePostText(DUSTY, person('p-jess', 'Jess'), 'Sparky')).toBe(
      'Dusty changed Jess’ nickname to Sparky',
    );
    expect(nicknamePostText(DUSTY, DUSTY, 'Dust Devil')).toBe(
      systemText(
        {
          type: 'nickname',
          person: DUSTY,
          by: DUSTY,
          oldNickname: 'Dusty',
          newNickname: 'Dust Devil',
        },
        DUSTY.id,
      ),
    );
  });

  it('says "your" to the payer of a confirmed payment', () => {
    const post: SystemPost = {
      type: 'payment_confirmed',
      tripId: 't1',
      recipient: MIKE,
      payer: DUSTY,
      forPerson: null,
      kind: 'pay',
      cents: 3831,
    };
    expect(systemText(post, SANDY.id)).toBe('Big Mike confirmed Dusty’s $38.31 payment');
    expect(systemText(post, DUSTY.id)).toBe('Big Mike confirmed your $38.31 payment');
    expect(systemText(post, MIKE.id)).toBe('You confirmed Dusty’s $38.31 payment');
    expect(systemText({ ...post, forPerson: SANDY, kind: 'refund', cents: 500 }, SMOKEY.id)).toBe(
      'Big Mike confirmed Dusty’s $5 refund for Sandy',
    );
  });

  it('words new pools, purchases and hand-offs', () => {
    const base = {
      type: 'pool_created' as const,
      tripId: 't1',
      poolId: 'p1',
      poolName: 'Firewood',
      by: MIKE,
      collector: MIKE,
      mode: 'pledge' as const,
      bought: false,
      goalCents: 25_000,
      payBy: '2028-01-20',
    };
    expect(systemText(base, DUSTY.id)).toBe(
      'Big Mike started Firewood · pledge any amount · pay by Thu, Jan 20',
    );
    expect(systemText({ ...base, mode: 'even', payBy: null }, DUSTY.id)).toBe(
      'Big Mike started Firewood · $250 split evenly',
    );
    expect(systemText({ ...base, mode: 'even', eachCents: 2500 }, DUSTY.id)).toBe(
      'Big Mike started Firewood · $25 each · pay by Thu, Jan 20',
    );
    expect(
      systemText(
        { ...base, poolName: 'Camp kitchen run', bought: true, goalCents: 18_640 },
        DUSTY.id,
      ),
    ).toBe('Big Mike added Camp kitchen run (already bought, $186.40)');
    expect(
      systemText(
        {
          type: 'pool_bought',
          tripId: 't1',
          poolId: 'p1',
          poolName: 'Firewood',
          by: MIKE,
          finalCents: 21_000,
        },
        DUSTY.id,
      ),
    ).toBe('Big Mike bought Firewood for $210');
    const handoff: SystemPost = {
      type: 'collector_changed',
      tripId: 't1',
      poolId: 'p1',
      poolName: 'Firewood',
      by: MIKE,
      collector: SANDY,
    };
    expect(systemText(handoff, DUSTY.id)).toBe('Big Mike handed collecting for Firewood to Sandy');
    expect(systemText(handoff, SANDY.id)).toBe('Big Mike handed collecting for Firewood to you');
    // A manager taking over collecting themselves.
    const takeOver: SystemPost = { ...handoff, by: DUSTY, collector: DUSTY };
    expect(systemText(takeOver, DUSTY.id)).toBe('You’re collecting for Firewood now');
    expect(systemText(takeOver, SANDY.id)).toBe('Dusty is collecting for Firewood now');
  });

  it('words the countdown and trip news', () => {
    const countdown: SystemPost = {
      type: 'countdown',
      tripId: 't1',
      tripName: 'Golden Hour',
      daysToGo: 10,
      forecastCoversTrip: true,
      tripDays: 4,
    };
    expect(systemText(countdown, null)).toBe('10 days to go. The forecast now covers all 4 days');
    expect(systemText({ ...countdown, daysToGo: 1, forecastCoversTrip: false }, null)).toBe(
      '1 day to go',
    );
    expect(
      systemText(
        {
          type: 'trip_created',
          tripId: 't2',
          tripName: 'Golden Hour',
          startDate: '2029-01-22',
          endDate: '2029-01-25',
        },
        null,
      ),
    ).toBe('2029 · Golden Hour is on: Jan 22 – 25. RSVP on Home');
    expect(
      systemText(
        {
          type: 'trip_changed',
          tripId: 't1',
          tripName: 'Golden Hour',
          fields: ['dates', 'offRamp'],
          by: MIKE,
        },
        null,
      ),
    ).toBe('Big Mike changed the dates and off-ramp for Golden Hour');
    expect(
      systemText(
        {
          type: 'trip_starts_soon',
          tripId: 't1',
          tripName: 'Golden Hour',
          startDate: '2028-01-27',
        },
        null,
      ),
    ).toBe('Golden Hour starts Thu, Jan 27');
  });

  it('links each post to its screen', () => {
    const pool: SystemPost = {
      type: 'pool_bought',
      tripId: 't1',
      poolId: 'p1',
      poolName: 'Firewood',
      by: MIKE,
      finalCents: 1,
    };
    expect(systemLink(pool, 't1')).toBe('/money/pools/p1?trip=t1');
    const paid: SystemPost = {
      type: 'payment_confirmed',
      tripId: 't1',
      recipient: MIKE,
      payer: DUSTY,
      forPerson: null,
      kind: 'pay',
      cents: 1,
    };
    expect(systemLink(paid, 't1')).toBe('/money');
    expect(systemLink(paid, 't2')).toBe('/money?trip=t1');
    const soon: SystemPost = {
      type: 'trip_starts_soon',
      tripId: 't1',
      tripName: 'Golden Hour',
      startDate: '2027-01-27',
    };
    expect(systemLink(soon, 't1')).toBe('/');
    expect(systemLink(soon, 't2')).toBe('/trips/t1');
    expect(
      systemLink(
        { type: 'nickname', person: SMOKEY, by: DUSTY, oldNickname: null, newNickname: 'x' },
        null,
      ),
    ).toBe('/people/p-smokey');
  });
});
