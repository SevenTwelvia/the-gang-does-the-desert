import { describe, expect, it } from 'vitest';
import { categoryInput } from './Categories';
import { evidenceInput } from './EvidenceSheet';
import { nomineeInput } from './Nominate';

const blank = {
  kind: 'person' as const,
  people: [] as string[],
  writeIn: '',
  forText: '',
  mediaId: null,
  messageId: null,
  reason: '',
  mediaIds: [] as string[],
  messageIds: [] as string[],
};

describe('add a nominee', () => {
  it('needs exactly one person, or 2 or more for a team', () => {
    expect(nomineeInput(blank)).toEqual({ ok: false, error: 'Pick who.' });
    expect(nomineeInput({ ...blank, people: ['a'], forText: ' the  taco bar ' })).toEqual({
      ok: true,
      body: { kind: 'person', userIds: ['a'], forText: 'the taco bar' },
    });
    expect(nomineeInput({ ...blank, kind: 'team', people: ['a'] })).toEqual({
      ok: false,
      error: 'Pick 2 or more for a team.',
    });
    expect(nomineeInput({ ...blank, kind: 'team', people: ['a', 'b'] })).toEqual({
      ok: true,
      body: { kind: 'team', userIds: ['a', 'b'] },
    });
  });

  it('checks a write-in’s name', () => {
    expect(nomineeInput({ ...blank, kind: 'writein' })).toEqual({
      ok: false,
      error: 'Add a name.',
    });
    expect(nomineeInput({ ...blank, kind: 'writein', writeIn: 'the wind' })).toEqual({
      ok: true,
      body: { kind: 'writein', name: 'the wind' },
    });
  });

  it('takes a photo or a message without a "for" line', () => {
    expect(nomineeInput({ ...blank, kind: 'media', forText: 'ignored' })).toEqual({
      ok: false,
      error: 'Pick a photo or video.',
    });
    expect(nomineeInput({ ...blank, kind: 'media', mediaId: 'm', forText: 'ignored' })).toEqual({
      ok: true,
      body: { kind: 'media', mediaId: 'm' },
    });
    expect(nomineeInput({ ...blank, kind: 'message', messageId: 'x' })).toEqual({
      ok: true,
      body: { kind: 'message', messageId: 'x' },
    });
  });

  it('sends optional evidence along', () => {
    expect(
      nomineeInput({ ...blank, people: ['a'], reason: 'It earned this.', mediaIds: ['m1'] }),
    ).toEqual({
      ok: true,
      body: {
        kind: 'person',
        userIds: ['a'],
        evidence: { reason: 'It earned this.', mediaIds: ['m1'] },
      },
    });
  });
});

describe('add evidence', () => {
  it('needs a reason, a photo or a message, by source', () => {
    expect(evidenceInput('reason', { reason: ' ', mediaIds: [], messageIds: [] })).toEqual({
      ok: false,
      error: 'Add a reason.',
    });
    expect(evidenceInput('media', { reason: 'x', mediaIds: ['m'], messageIds: ['y'] })).toEqual({
      ok: true,
      body: { mediaIds: ['m'] },
    });
    expect(evidenceInput('chat', { reason: '', mediaIds: [], messageIds: [] })).toEqual({
      ok: false,
      error: 'Pick a message.',
    });
  });
});

describe('a category', () => {
  it('needs a name and one emoji', () => {
    const f = {
      name: '',
      emoji: '🏕️',
      description: '',
      kinds: 'any' as const,
      loser: false,
      crown: false,
    };
    expect(categoryInput(f)).toEqual({ ok: false, error: 'Add a name.' });
    expect(categoryInput({ ...f, name: 'Best Camp Addition', emoji: 'ab' })).toEqual({
      ok: false,
      error: 'Pick one emoji.',
    });
    expect(
      categoryInput({
        ...f,
        name: ' Drunk  King ',
        emoji: '👑',
        crown: true,
        description: 'Long may they reign.',
      }),
    ).toEqual({
      ok: true,
      body: {
        name: 'Drunk King',
        emoji: '👑',
        description: 'Long may they reign.',
        kinds: 'any',
        loser: false,
        crown: true,
      },
    });
  });
});
