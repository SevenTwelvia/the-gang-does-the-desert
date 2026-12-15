import { describe, expect, it } from 'vitest';
import { checkAmount, type Person, type PersonLite } from '@dg/shared/client';
import { AMOUNT_NOUN, collectorsFrom, readItems } from './PoolForm';

function person(nickname: string, over: Partial<Person> = {}): Person {
  return {
    id: nickname.toLowerCase(),
    nickname,
    firstName: nickname,
    lastName: 'X',
    color: '#bf5522',
    avatarUrl: null,
    isAdmin: false,
    isOwner: false,
    status: 'active',
    ...over,
  };
}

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
    expect(checkAmount('', AMOUNT_NOUN)).toEqual({
      ok: false,
      error: 'Enter the total to split in dollars, like 25 or 13.50.',
    });
    expect(checkAmount('0', AMOUNT_NOUN)).toEqual({
      ok: false,
      error: 'The total to split has to be more than $0.',
    });
  });

  it('offers only active members as collectors', () => {
    const chef = person('Chef');
    const left = person('Gone', { status: 'left' });
    const jess = person('Jess');
    const removed = person('Sunny', { status: 'removed' });
    const people = [jess, left, chef, removed];
    const names = (list: PersonLite[]) => list.map((p) => p.nickname);
    expect(names(collectorsFrom(people))).toEqual(['Chef', 'Jess']);
    expect(collectorsFrom(undefined)).toEqual([]);
  });
});
