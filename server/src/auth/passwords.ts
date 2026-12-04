import { hash, verify } from '@node-rs/argon2';
import zxcvbnCore from '@zxcvbn-ts/core';
import zxcvbnCommon from '@zxcvbn-ts/language-common';
import zxcvbnEn from '@zxcvbn-ts/language-en';
import { PASSWORD_MAX, PASSWORD_MIN, charCount } from '@dg/shared';

/**
 * Backup passwords are hashed with Argon2id. The settings are well above the OWASP minimum
 * (19 MiB, 2 passes); the NAS has plenty of memory and sign-ins are rare.
 */
const ARGON2 = {
  algorithm: 2 /* Argon2id */,
  memoryCost: 64 * 1024,
  timeCost: 3,
  parallelism: 1,
} as const;

export function hashPassword(password: string): Promise<string> {
  return hash(password.normalize('NFC'), ARGON2);
}

export async function verifyPassword(stored: string, password: string): Promise<boolean> {
  try {
    return await verify(stored, password.normalize('NFC'));
  } catch {
    return false;
  }
}

let dummyHash: Promise<string> | null = null;
/** Spends the same effort as a real check, so unknown usernames can't be spotted by timing. */
export async function burnPasswordCheck(password: string): Promise<void> {
  dummyHash ??= hashPassword('not-a-real-password-just-for-timing');
  await verifyPassword(await dummyHash, password);
}

// zxcvbn-ts: built-in lists of common passwords, words and names, plus pattern checks
// (keyboard rows, repeats, sequences, dates). Everything runs here; nothing is looked up online.
const zxcvbn = new zxcvbnCore.ZxcvbnFactory({
  dictionary: { ...zxcvbnCommon.dictionary, ...zxcvbnEn.dictionary },
  graphs: zxcvbnCommon.adjacencyGraphs,
  translations: zxcvbnEn.translations,
});

/**
 * The owner's rule: at least 12 characters and no common passwords. "Common" here means
 * anything zxcvbn rates below 3 of 4 (guessable in under ~10^8 tries), which also catches
 * look-alikes such as "passwordpassword" or "qwertyuiop12" and passwords built from the
 * person's own names. Returns a friendly message, or null when the password is fine.
 */
export function passwordProblem(password: string, personal: string[]): string | null {
  const n = charCount(password);
  if (n < PASSWORD_MIN) return `Use at least ${PASSWORD_MIN} characters.`;
  if (n > PASSWORD_MAX) return 'That password is too long.';
  const words = [...personal, 'desert', 'gang', 'desertgang', 'the gang does the desert']
    .flatMap((w) => [w, ...w.split(/[\s._-]+/)])
    .map((w) => w.toLowerCase())
    .filter((w) => w.length >= 3);
  const result = zxcvbn.check(password.slice(0, 100), words);
  if (result.score >= 3) return null;
  const warning = result.feedback.warning;
  if (warning && /personal|page related/i.test(warning)) {
    return "That's too close to your name or username. Pick something else.";
  }
  if (warning && /common|similar/i.test(warning))
    return "That's a common password. Pick one that's harder to guess.";
  return 'That password is too easy to guess. A few random words together work well.';
}
