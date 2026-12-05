import { z } from 'zod';
import {
  INVITE_DAYS_MAX,
  NOTIFY_CATEGORIES,
  ONBOARDING_STEPS,
  PASSWORD_MAX,
  PAY_APPS,
  USERNAME_MAX,
} from './constants';
import {
  MONEY_MAX_CENTS,
  POOL_ITEMS_MAX,
  POOL_ITEM_QTY_MAX,
  checkComment,
  checkItemName,
  checkLink,
  checkPoolName,
  checkPoolNotes,
} from './money';

import { FORBIDDEN_CHARS, INVITE_TOKEN_PATTERN, cleanLine, normalizeCode } from './text';
import { daysBetween, isDate } from './dates';
import { ORGANIZERS_MAX, ORGANIZERS_MIN, TRIP_DAYS_MAX, inUS, round } from './trips';
import {
  checkDescription,
  checkOffRampName,
  checkTripName,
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

/**
 * The alerts list: everything, only account alerts (ACCOUNT_ALERT_TYPES) with kind=account, or
 * only money alerts (MONEY_ALERT_TYPES) with kind=money.
 */
export const notificationsQuerySchema = z.object({ kind: z.enum(['account', 'money']).optional() });

const base64url = z.string().regex(/^[A-Za-z0-9_-]+={0,2}$/);

/** A browser's push subscription (PushSubscription.toJSON()). */
export const pushSubscriptionSchema = z.object({
  endpoint: z.url({ protocol: /^https$/ }).max(2048),
  keys: z.object({ p256dh: base64url.min(40).max(200), auth: base64url.min(8).max(64) }),
});

// ---- Trips ----

export const tripNameSchema = fromCheck(checkTripName);
export const offRampNameSchema = fromCheck(checkOffRampName);
export const descriptionSchema = fromCheck(checkDescription);

export const dateSchema = z.string().refine(isDate, { message: 'Pick a real date.' });

const id = z.string().min(1).max(64);

export const offRampSchema = z
  .object({
    name: offRampNameSchema,
    lat: z.number().min(-90).max(90),
    lon: z.number().min(-180).max(180),
  })
  .refine((p) => inUS(p.lat, p.lon), {
    message: 'Camp is always in the US. Check the coordinates.',
    path: ['lat'],
  })
  .transform((p) => ({ name: p.name, lat: round(p.lat, 5), lon: round(p.lon, 5) }));

function datesInOrder(t: { startDate?: string; endDate?: string }, ctx: z.RefinementCtx): void {
  if (!t.startDate || !t.endDate) return;
  if (t.endDate < t.startDate) {
    ctx.addIssue({ code: 'custom', message: 'The trip ends before it starts.', path: ['endDate'] });
  } else if (daysBetween(t.startDate, t.endDate) + 1 > TRIP_DAYS_MAX) {
    ctx.addIssue({
      code: 'custom',
      message: `Trips can be up to ${TRIP_DAYS_MAX} days long.`,
      path: ['endDate'],
    });
  }
}

export const createTripSchema = z
  .object({
    name: tripNameSchema,
    startDate: dateSchema,
    endDate: dateSchema,
    description: descriptionSchema.optional(),
    offRamp: offRampSchema.optional(),
    organizerIds: z.array(id).min(ORGANIZERS_MIN).max(ORGANIZERS_MAX),
  })
  .superRefine(datesInOrder);

export const updateTripSchema = z
  .object({
    name: tripNameSchema.optional(),
    startDate: dateSchema.optional(),
    endDate: dateSchema.optional(),
    description: descriptionSchema.optional(),
    offRamp: offRampSchema.nullable().optional(),
    organizerIds: z.array(id).min(ORGANIZERS_MIN).max(ORGANIZERS_MAX).optional(),
    /** Removes the cover (the most-favorited photo is used instead, once Media exists). */
    removeCover: z.literal(true).optional(),
  })
  .superRefine(datesInOrder);

export const rsvpSchema = z.object({
  status: z.enum(['going', 'not_going']),
  /** Organizers and admins can answer for someone else. */
  userId: id.optional(),
});

export const addTripGuestSchema = z.object({ userId: id });

export const weatherRangeSchema = z.object({
  from: dateSchema.optional(),
  to: dateSchema.optional(),
});

export const routeRequestSchema = z.object({
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
});

export const coverQuerySchema = z.object({
  accent: z.string().regex(/^#[0-9a-fA-F]{6}$/),
});

// ---- Money ----

const cents = z.number().int().min(1).max(MONEY_MAX_CENTS);
const optionalDate = dateSchema.nullable().optional();

export const poolNameSchema = fromCheck(checkPoolName);
export const poolNotesSchema = fromCheck(checkPoolNotes);
export const commentSchema = z.object({ body: fromCheck(checkComment) });
export const linkSchema = fromCheck(checkLink).transform((s) => (s ? s : null));

export const poolItemSchema = z.object({
  name: fromCheck(checkItemName),
  qty: z.number().int().min(1).max(POOL_ITEM_QTY_MAX),
  unitCents: z.number().int().min(0).max(MONEY_MAX_CENTS),
});

export const createPoolSchema = z
  .object({
    name: poolNameSchema,
    mode: z.enum(['pledge', 'even', 'optin']),
    /** "Already bought": the goal is what was paid, and people pay the buyer back. */
    bought: z.boolean().default(false),
    goalCents: cents,
    payBy: optionalDate,
    buyOn: optionalDate,
    /** Who collects (the creator by default). */
    collectorId: id.optional(),
    /** The trip it's for (the current trip, the one on Home, if left out). */
    tripId: id.optional(),
    notes: poolNotesSchema.optional(),
    link: linkSchema.optional(),
    items: z.array(poolItemSchema).max(POOL_ITEMS_MAX).optional(),
  })
  .refine((p) => !(p.bought && p.mode === 'pledge'), {
    message: 'Already-bought pools are split evenly or among people who opt in.',
    path: ['mode'],
  });

export const updatePoolSchema = z.object({
  name: poolNameSchema.optional(),
  goalCents: cents.optional(),
  payBy: optionalDate,
  buyOn: optionalDate,
  notes: poolNotesSchema.optional(),
  link: linkSchema.nullable().optional(),
  items: z.array(poolItemSchema).max(POOL_ITEMS_MAX).optional(),
  removeReceipt: z.literal(true).optional(),
});

export const pledgeSchema = z.object({ cents });
export const optInSchema = z.object({ in: z.boolean() });
export const boughtSchema = z.object({ finalCents: cents });
export const collectorSchema = z.object({ userId: id });
export const forgiveSchema = z.object({ userId: id, cents: cents.optional() });

export const createPaymentSchema = z.object({
  tripId: id,
  /** pay: a share or pledge to its collector. refund: a collector paying back an overpayment. */
  kind: z.enum(['pay', 'refund']).default('pay'),
  /** Who gets the money (and taps Got it). */
  to: id,
  /** Paying for someone else (pay only). */
  forUserId: id.optional(),
  cents,
  app: z.enum(PAY_APPS).optional(),
  /** Which pools it covers; by default the earliest pay-by date first. */
  parts: z
    .array(z.object({ poolId: id, cents }))
    .min(1)
    .max(50)
    .optional(),
});

export const moneyQuerySchema = z.object({ trip: id.optional() });

/** Who owes one collector on a trip ("Paying for someone else?"). */
export const owingQuerySchema = z.object({ trip: id.optional(), to: id });

export const historyQuerySchema = z.object({
  filter: z.enum(['all', 'pledges', 'payments', 'edits']).default('all'),
  pool: id.optional(),
  before: z.coerce.number().int().positive().optional(),
});
