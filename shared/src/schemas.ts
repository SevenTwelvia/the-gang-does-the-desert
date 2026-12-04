import { z } from 'zod';
import {
  INVITE_DAYS_MAX,
  NOTIFY_CATEGORIES,
  ONBOARDING_STEPS,
  PASSWORD_MAX,
  PAY_APPS,
  USERNAME_MAX,
} from './constants';
import { FORBIDDEN_CHARS, INVITE_TOKEN_PATTERN, cleanLine, normalizeCode } from './text';
import {
  checkFirstName,
  checkLastName,
  checkNickname,
  checkPasskeyName,
  checkPassword,
  checkUsername,
  type Checked,
} from './validate';
import type { Ticket } from './types';

/** Builds a zod schema from one of the shared checks, keeping its cleaned value and message. */
function fromCheck(check: (s: string) => Checked) {
  return z.string().transform((input, ctx) => {
    const r = check(input);
    if (r.ok) return r.value;
    ctx.addIssue({ code: 'custom', message: r.error, input });
    return z.NEVER;
  });
}

export const firstNameSchema = fromCheck(checkFirstName);
export const lastNameSchema = fromCheck(checkLastName);
export const nicknameSchema = fromCheck(checkNickname);
export const passkeyNameSchema = fromCheck(checkPasskeyName);
export const usernameSchema = fromCheck(checkUsername);
export const passwordSchema = fromCheck(checkPassword);

export const recoveryCodeSchema = z
  .string()
  .max(40)
  .transform(normalizeCode)
  .pipe(
    z.string().regex(/^[0-9A-HJKMNP-TV-Z]{8}$/, { message: 'Recovery codes look like 7HQ2-K9MD.' }),
  );

export const inviteTokenSchema = z.string().regex(INVITE_TOKEN_PATTERN, {
  message: 'This invite link is incomplete.',
});

export const ticketSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('invite'), token: inviteTokenSchema }),
  z.object({ type: z.literal('setup'), code: z.string().min(1).max(100) }),
]) satisfies z.ZodType<Ticket>;

export const newAccountSchema = z.object({
  ticket: ticketSchema,
  firstName: firstNameSchema,
  lastName: lastNameSchema,
  username: usernameSchema,
});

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
