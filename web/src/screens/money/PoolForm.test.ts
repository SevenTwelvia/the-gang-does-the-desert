import { describe, expect, it } from 'vitest';
import { checkAmount, type Person, type PersonLite, type Trip } from '@dg/shared/client';
import { amountNoun, collectorsFrom, readItems } from './PoolForm';

function person(nickname: string, over: Partial<Person> = {}): Person {
  return {
    id: nickname.toLowerCase(),
    nickname,
    firstName: nickname,
    lastName: 'X',
    color: '#bf5522',
    avatarUrl: null,
    kind: 'member',
    isAdmin: false,
    isOwner: false,
    status: 'active',
    ...over,
  };
}

const lite = ({
  id,
  nickname,
  firstName,
  lastName,
  color,
  avatarUrl,
  kind,
}: Person): PersonLite => ({
  id,
  nickname,
  firstName,
  lastName,
  color,
  avatarUrl,
  kind,
});

describe('the new pool form', () => {
  it('reads item prices up to the most a price can be', () => {
    const item = (price: string) => [{ key: 1, name: 'Generator', qty: '1', price }];
    expect(readItems(item('1500000')).error).toBe('Generator: a price can be up to $100,000.');
    expect(readItems(item('100000'))).toEqual({
      items: [{ name: 'Generator', qty: 1, unitCents: 10_000_000 }],
      error: null,
    });
  });

  it('names the amount the way the form asks for it', () => {
    expect(checkAmount('', amountNoun('bought'))).toEqual({
      ok: false,
      error: 'Enter the amount you paid in dollars, like 25 or 13.50.',
    });
    expect(checkAmount('0', amountNoun('even'))).toEqual({
      ok: false,
      error: 'The total to split has to be more than $0.',
    });
    expect(amountNoun('even')).toBe('total to split');
  });

  it('offers only people the server lets collect', () => {
    const chef = person('Chef');
    const left = person('Gone', { status: 'left' });
    const guest = person('Jess', { kind: 'guest' });
    const maybe = person('Rattler', { kind: 'guest' });
    const quit = person('Sunny', { kind: 'guest', status: 'left' });
    const people = [chef, left, guest, maybe, quit];
    const rsvp = (status: Trip['status']): Pick<Trip, 'status' | 'rsvp'> => ({
      status,
      rsvp: { mine: null, going: [lite(guest), lite(quit)], notGoing: [lite(maybe)], noAnswer: [] },
    });
    const names = (list: PersonLite[]) => list.map((p) => p.nickname);
    expect(names(collectorsFrom(people, rsvp('upcoming')))).toEqual(['Chef', 'Jess', 'Rattler']);
    // Once the trip is over, only guests who went can see it.
    expect(names(collectorsFrom(people, rsvp('past')))).toEqual(['Chef', 'Jess']);
    expect(collectorsFrom(undefined, undefined)).toEqual([]);
  });
});
