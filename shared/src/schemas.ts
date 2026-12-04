import { z } from 'zod';
import {
  INVITE_DAYS_MAX,
  NOTIFY_CATEGORIES,
  NAME_MAX,
  NICKNAME_MAX,
  ONBOARDING_STEPS,
  PASSKEY_NAME_MAX,
  PASSWORD_MAX,
  PASSWORD_MIN,
  PAY_APPS,
  USERNAME_MAX,
  USERNAME_MIN,
} from './constants';

// Control characters and bidirectional overrides (used to spoof names) are never allowed.
// eslint-disable-next-line no-control-regex
const FORBIDDEN_CHARS = /[\u0000-\u001F\u007F-\u009F‎‏‪-‮⁦-⁩]/;

/** Trims, NFC-normalizes and collapses whitespace in one-line text. */
export function cleanLine(s: string): string {
  return s.normalize('NFC').replace(/\s+/g, ' ').trim();
}

/** Counts characters the way people do (emoji count once). */
export function charCount(s: string): number {
  return [...s].length;
}

function line(label: string, min: number, max: number) {
  return z
    .string()
    .transform(cleanLine)
    .pipe(
      z
        .string()
        .refine((s) => charCount(s) >= min, {
          message: min === 1 ? `Enter a ${label}.` : `${label} is too short.`,
        })
        .refine((s) => charCount(s) <= max, {
          message: `Keep the ${label} under ${max + 1} characters.`,
        })
        .refine((s) => !FORBIDDEN_CHARS.test(s), {
          message: `The ${label} has characters we can't use.`,
        }),
    );
}

export const firstNameSchema = line('first name', 1, NAME_MAX);
export const lastNameSchema = z
  .string()
  .transform(cleanLine)
  .pipe(
    z
      .string()
      .refine((s) => charCount(s) <= NAME_MAX, { message: 'That last name is too long.' })
      .refine((s) => !FORBIDDEN_CHARS.test(s), {
        message: "The last name has characters we can't use.",
      }),
  );
export const nicknameSchema = line('nickname', 1, NICKNAME_MAX);
export const passkeyNameSchema = line('name', 1, PASSKEY_NAME_MAX);

export const USERNAME_PATTERN = /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/;

/** Usernames are only for password sign-in; they're lowercase and unique. */
export const usernameSchema = z
  .string()
  .transform((s) => s.trim().toLowerCase())
  .pipe(
    z
      .string()
      .min(USERNAME_MIN, { message: `Usernames need at least ${USERNAME_MIN} characters.` })
      .max(USERNAME_MAX, { message: `Usernames can have up to ${USERNAME_MAX} characters.` })
      .regex(USERNAME_PATTERN, {
        message:
          'Use letters, numbers, dots, dashes or underscores, starting and ending with a letter or number.',
      }),
  );

export const passwordSchema = z
  .string()
  .refine((s) => charCount(s) >= PASSWORD_MIN, {
    message: `Use at least ${PASSWORD_MIN} characters.`,
  })
  .refine((s) => charCount(s) <= PASSWORD_MAX, { message: 'That password is too long.' });

// Crockford base32: no I, L, O or U, so codes are easy to read aloud and type.
export const CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** Normalizes a typed code: drops spaces and dashes, uppercases, fixes look-alikes. */
export function normalizeCode(s: string): string {
  return s
    .toUpperCase()
    .replace(/[\s-]+/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
}

/** Formats a normalized code in groups of four: 7HQ2-K9MD. */
export function formatCode(s: string): string {
  return (s.match(/.{1,4}/g) ?? []).join('-');
}

export const recoveryCodeSchema = z
  .string()
  .max(40)
  .transform(normalizeCode)
  .pipe(
    z.string().regex(/^[0-9A-HJKMNP-TV-Z]{8}$/, { message: 'Recovery codes look like 7HQ2-K9MD.' }),
  );

export const INVITE_TOKEN_PATTERN = /^[A-Za-z0-9]{16}$/;
export const inviteTokenSchema = z.string().regex(INVITE_TOKEN_PATTERN, {
  message: 'This invite link is incomplete.',
});

export const ticketSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('invite'), token: inviteTokenSchema }),
  z.object({ type: z.literal('setup'), code: z.string().min(1).max(100) }),
]);
export type Ticket = z.infer<typeof ticketSchema>;

export const newAccountSchema = z.object({
  ticket: ticketSchema,
  firstName: firstNameSchema,
  lastName: lastNameSchema,
  username: usernameSchema,
});
export type NewAccountInput = z.input<typeof newAccountSchema>;

export const registerPasswordSchema = newAccountSchema.extend({ password: passwordSchema });

export const usernameCheckSchema = z.object({ ticket: ticketSchema, username: usernameSchema });

export const setupCodeSchema = z.object({ code: z.string().min(1).max(100) });

export const passwordSignInSchema = z.object({
  username: z
    .string()
    .trim()
    .toLowerCase()
    .min(1)
    .max(USERNAME_MAX * 2),
  password: z
    .string()
    .min(1)
    .max(PASSWORD_MAX * 4),
});

export const recoverySignInSchema = z.object({
  username: z
    .string()
    .trim()
    .toLowerCase()
    .min(1)
    .max(USERNAME_MAX * 2),
  code: recoveryCodeSchema,
});

const handle = z
  .string()
  .transform(cleanLine)
  .pipe(
    z
      .string()
      .max(64, { message: 'That handle is too long.' })
      .refine((s) => !FORBIDDEN_CHARS.test(s), {
        message: "That handle has characters we can't use.",
      }),
  );

export const payHandlesSchema = z
  .object(
    Object.fromEntries(PAY_APPS.map((app) => [app, handle.optional()])) as Record<
      (typeof PAY_APPS)[number],
      z.ZodOptional<typeof handle>
    >,
  )
  .transform((handles) => {
    const out: Partial<Record<(typeof PAY_APPS)[number], string>> = {};
    for (const app of PAY_APPS) {
      let v = handles[app];
      if (!v) continue;
      if (app === 'venmo') v = v.replace(/^@+/, '');
      if (app === 'cashapp') v = v.replace(/^\$+/, '');
      if (v) out[app] = v;
    }
    return out;
  });

export const appearanceSchema = z.enum(['system', 'light', 'dark']);
export const previewSchema = z.enum(['full', 'name', 'generic']);

export const notifyPrefsSchema = z.object(
  Object.fromEntries(NOTIFY_CATEGORIES.map((c) => [c, z.boolean().optional()])) as Record<
    (typeof NOTIFY_CATEGORIES)[number],
    z.ZodOptional<z.ZodBoolean>
  >,
);

export const updateMeSchema = z.object({
  firstName: firstNameSchema.optional(),
  lastName: lastNameSchema.optional(),
  payHandles: payHandlesSchema.optional(),
  onboardingStep: z.enum(ONBOARDING_STEPS).optional(),
  appearance: appearanceSchema.optional(),
  lockScreenPreview: previewSchema.optional(),
  notify: notifyPrefsSchema.optional(),
});

export const nicknameChangeSchema = z.object({ nickname: nicknameSchema });
export const usernameChangeSchema = z.object({ username: usernameSchema });
export const setPasswordSchema = z.object({ password: passwordSchema });
export const renamePasskeySchema = z.object({ name: passkeyNameSchema });
export const reauthPasswordSchema = z.object({
  password: z
    .string()
    .min(1)
    .max(PASSWORD_MAX * 4),
});

export const createInviteSchema = z.object({
  kind: z.enum(['member', 'guest']).default('member'),
  tripId: z.string().min(1).max(64).optional(),
  days: z.number().int().min(1).max(INVITE_DAYS_MAX).optional(),
});

export const setAdminSchema = z.object({ isAdmin: z.boolean() });

export const markReadSchema = z.object({
  ids: z.array(z.string().min(1).max(64)).max(200).optional(),
});

const base64url = z.string().regex(/^[A-Za-z0-9_-]+={0,2}$/);

/** A browser's push subscription (PushSubscription.toJSON()). */
export const pushSubscriptionSchema = z.object({
  endpoint: z.url({ protocol: /^https$/ }).max(2048),
  keys: z.object({ p256dh: base64url.min(40).max(200), auth: base64url.min(8).max(64) }),
});
