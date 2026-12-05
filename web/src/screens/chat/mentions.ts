// @mention suggestions in the message box (requirements §8): typing "@" offers people, nickname
// first with the real name beside it, and "everyone" first. Tested in chatMentions.test.ts.

import type { Person } from '@dg/shared/client';

export interface MentionQuery {
  /** Where the "@" is. */
  start: number;
  /** What's typed after it, lower case. */
  q: string;
}

/** The "@…" being typed just before the caret, if any. */
export function mentionQuery(text: string, caret: number): MentionQuery | null {
  const before = text.slice(0, caret);
  const at = before.lastIndexOf('@');
  if (at < 0) return null;
  if (at > 0 && /[\p{L}\p{N}_]/u.test(before[at - 1]!)) return null;
  const q = before.slice(at + 1);
  if (q.length > 32 || /[\n@]/.test(q) || /^\s/.test(q) || /\s{2}/.test(q)) return null;
  return { start: at, q: q.toLocaleLowerCase() };
}

export type MentionOption =
  | { kind: 'everyone' }
  | {
      kind: 'person';
      person: Pick<Person, 'id' | 'nickname' | 'firstName' | 'lastName' | 'color' | 'avatarUrl'>;
    };

/** "everyone" first, then people whose nickname (or real name) starts with what's typed. */
export function mentionOptions(
  q: string,
  people: ReadonlyArray<
    Pick<Person, 'id' | 'nickname' | 'firstName' | 'lastName' | 'color' | 'avatarUrl' | 'status'>
  >,
  meId: string,
  max = 6,
): MentionOption[] {
  const out: MentionOption[] = [];
  // A finished mention ("@Marisol " just picked or typed) suggests nothing more, though
  // "marisol " still starts "Marisol Vega".
  const whole = q.trimEnd();
  if (
    whole !== q &&
    (whole === 'everyone' || people.some((p) => p.nickname.toLocaleLowerCase() === whole))
  ) {
    return out;
  }
  if ('everyone'.startsWith(q)) out.push({ kind: 'everyone' });
  const starts = (s: string) => s.toLocaleLowerCase().startsWith(q);
  const words = (s: string) =>
    s
      .toLocaleLowerCase()
      .split(/\s+/)
      .some((w) => w.startsWith(q));
  const active = people.filter((p) => p.status === 'active' && p.id !== meId);
  const first = active.filter((p) => starts(p.nickname));
  const rest = active.filter(
    (p) =>
      !first.includes(p) &&
      (words(p.nickname) ||
        starts(p.firstName) ||
        starts(p.lastName) ||
        starts(`${p.firstName} ${p.lastName}`)),
  );
  const byName = (a: { nickname: string }, b: { nickname: string }) =>
    a.nickname.localeCompare(b.nickname);
  for (const p of [...first.sort(byName), ...rest.sort(byName)])
    out.push({ kind: 'person', person: p });
  return out.slice(0, max);
}

/** The text with the "@…" being typed replaced by the full mention, and where the caret goes. */
export function insertMention(
  text: string,
  query: MentionQuery,
  caret: number,
  name: string,
): { text: string; caret: number } {
  const insert = `@${name} `;
  const after = text.slice(caret).replace(/^ /, '');
  return { text: text.slice(0, query.start) + insert + after, caret: query.start + insert.length };
}
