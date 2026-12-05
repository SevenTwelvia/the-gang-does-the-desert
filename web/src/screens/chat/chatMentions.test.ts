import { describe, expect, it } from 'vitest';
import { insertMention, mentionOptions, mentionQuery } from './mentions';

const p = (
  id: string,
  nickname: string,
  firstName: string,
  lastName: string,
  status: 'active' | 'left' = 'active',
) => ({
  id,
  nickname,
  firstName,
  lastName,
  color: '#000',
  avatarUrl: null,
  status,
});

const PEOPLE = [
  p('mike', 'Big Mike', 'Michael', 'Alvarez'),
  p('sandy', 'Sandy', 'Alexandra', 'Sandoval'),
  p('scout', 'Scout', 'Lena', 'Fox'),
  p('dusty', 'Dusty', 'Dustin', 'Hale'),
  p('gone', 'Sam', 'Sam', 'Old', 'left'),
];

describe('@mentions in the message box', () => {
  it('finds the mention being typed before the caret', () => {
    expect(mentionQuery('hey @Sa', 7)).toEqual({ start: 4, q: 'sa' });
    expect(mentionQuery('@', 1)).toEqual({ start: 0, q: '' });
    expect(mentionQuery('@Big M', 6)).toEqual({ start: 0, q: 'big m' });
    expect(mentionQuery('mail me@home', 12)).toBeNull();
    expect(mentionQuery('@ nope', 6)).toBeNull();
    expect(mentionQuery('@Sandy\nthen', 11)).toBeNull();
    expect(mentionQuery('no at sign', 5)).toBeNull();
  });

  it('offers everyone first, then nicknames, then real names, without you or people who left', () => {
    const names = (q: string) =>
      mentionOptions(q, PEOPLE, 'dusty').map((o) =>
        o.kind === 'everyone' ? 'everyone' : o.person.nickname,
      );
    expect(names('')).toEqual(['everyone', 'Big Mike', 'Sandy', 'Scout']);
    expect(names('s')).toEqual(['Sandy', 'Scout']);
    expect(names('e')).toEqual(['everyone']);
    expect(names('mi')).toEqual(['Big Mike']);
    expect(names('alex')).toEqual(['Sandy']);
    expect(names('du')).toEqual([]);
  });

  it('puts the whole nickname in, with a space after', () => {
    const q = mentionQuery('hi @bi there', 6)!;
    expect(insertMention('hi @bi there', q, 6, 'Big Mike')).toEqual({
      text: 'hi @Big Mike there',
      caret: 13,
    });
  });
});
