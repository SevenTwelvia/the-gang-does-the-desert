import {
  NAME_MAX,
  NICKNAME_MAX,
  PASSKEY_NAME_MAX,
  PASSWORD_MAX,
  PASSWORD_MIN,
  USERNAME_MAX,
  USERNAME_MIN,
} from './constants';
import { OFFRAMP_NAME_MAX, TRIP_DESCRIPTION_MAX, TRIP_NAME_MAX } from './trips';
import { FORBIDDEN_CHARS, USERNAME_PATTERN, charCount, cleanLine } from './text';

/**
 * The rules for names, usernames and passwords, in one place: the server's schemas are built
 * from these, and the app uses them to explain problems before sending anything.
 */
export type Checked = { ok: true; value: string } | { ok: false; error: string };

const ok = (value: string): Checked => ({ ok: true, value });
const fail = (error: string): Checked => ({ ok: false, error });

function line(label: string, min: number, max: number) {
  return (input: string): Checked => {
    const s = cleanLine(input);
    if (charCount(s) < min) return fail(min === 1 ? `Enter a ${label}.` : `${label} is too short.`);
    if (charCount(s) > max) return fail(`Keep the ${label} under ${max + 1} characters.`);
    if (FORBIDDEN_CHARS.test(s)) return fail(`The ${label} has characters we can't use.`);
    return ok(s);
  };
}

export const checkFirstName = line('first name', 1, NAME_MAX);
export const checkNickname = line('nickname', 1, NICKNAME_MAX);
export const checkPasskeyName = line('name', 1, PASSKEY_NAME_MAX);

/** Last names are optional. */
export function checkLastName(input: string): Checked {
  const s = cleanLine(input);
  if (charCount(s) > NAME_MAX) return fail('That last name is too long.');
  if (FORBIDDEN_CHARS.test(s)) return fail("The last name has characters we can't use.");
  return ok(s);
}

/** Usernames are only for password sign-in; they're lowercase and unique. */
export function checkUsername(input: string): Checked {
  const s = input.trim().toLowerCase();
  if (s.length < USERNAME_MIN) return fail(`Usernames need at least ${USERNAME_MIN} characters.`);
  if (s.length > USERNAME_MAX) return fail(`Usernames can have up to ${USERNAME_MAX} characters.`);
  if (!USERNAME_PATTERN.test(s)) {
    return fail(
      'Use letters, numbers, dots, dashes or underscores, starting and ending with a letter or number.',
    );
  }
  return ok(s);
}

/** Backup passwords: long enough (the server also blocks common and guessable ones). */
export function checkPassword(s: string): Checked {
  if (charCount(s) < PASSWORD_MIN) return fail(`Use at least ${PASSWORD_MIN} characters.`);
  if (charCount(s) > PASSWORD_MAX) return fail('That password is too long.');
  return ok(s);
}

export const checkTripName = line('trip name', 1, TRIP_NAME_MAX);
export const checkOffRampName = line('off-ramp name', 1, OFFRAMP_NAME_MAX);

/** A short paragraph: line breaks are kept (up to two in a row), other control characters aren't. */
export function checkDescription(input: string): Checked {
  const s = input
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.replace(/[^\S\n]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (charCount(s) > TRIP_DESCRIPTION_MAX)
    return fail(`Keep the description under ${TRIP_DESCRIPTION_MAX + 1} characters.`);
  if (FORBIDDEN_CHARS.test(s.replace(/\n/g, ' ')))
    return fail("The description has characters we can't use.");
  return ok(s);
}
