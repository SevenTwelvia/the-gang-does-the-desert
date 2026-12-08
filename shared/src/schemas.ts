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
import {
  ASSET_NAME_MAX,
  ATTACHMENTS_MAX,
  MESSAGES_PAGE,
  POLL_OPTIONS_MAX,
  POLL_OPTIONS_MIN,
  POLL_OPTION_MAX,
  POLL_QUESTION_MAX,
  REACTION_MAX_CHARS,
  VOICE_MAX_MS,
  VOICE_PEAKS,
  checkMessageText,
} from './chat';
import { daysBetween, isDate } from './dates';
import {
  HASHTAGS_PER_ITEM_MAX,
  HASHTAG_MAX,
  MEDIA_ZIP_PICK_MAX,
  TAGS_PER_ITEM_MAX,
  checkCaption,
  checkMediaComment,
  checkTakedownReason,
} from './media';
import {
  CATEGORIES_MAX,
  EVIDENCE_BATCH_MAX,
  TEAM_MAX,
  checkCategoryDescription,
  checkCategoryEmoji,
  checkCategoryName,
  checkNomineeFor,
  checkReason,
  checkWriteIn,
} from './prizes';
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
 * The alerts list: everything, only account alerts (ACCOUNT_ALERT_TYPES) with kind=account,
 * only money alerts (MONEY_ALERT_TYPES) with kind=money, or only Media alerts
 * (MEDIA_ALERT_TYPES) with kind=media.
 */
export const notificationsQuerySchema = z.object({
  kind: z.enum(['account', 'money', 'media', 'prizes']).optional(),
});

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
    /** The total to split. Pledge pools have no goal: it's ignored. */
    goalCents: cents.optional(),
    payBy: optionalDate,
    buyOn: optionalDate,
    /** Who collects (the creator by default). */
    collectorId: id.optional(),
    /** The trip it's for (the current trip, the one on Home, if left out). */
    tripId: id.optional(),
    notes: poolNotesSchema.optional(),
    link: linkSchema.optional(),
    items: z.array(poolItemSchema).max(POOL_ITEMS_MAX).optional(),
    /** New pool's "Post in chat" switch: an automatic post tells the group. */
    postInChat: z.boolean().default(true),
  })
  .refine((p) => p.mode === 'pledge' || p.goalCents !== undefined, {
    message: 'Enter the amount in dollars.',
    path: ['goalCents'],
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
/**
 * Opting in or out of an opt-in split. cents: the amount the person pays (null: an even part of
 * what's left once others' amounts are taken out); left out, an amount already set stays.
 */
export const optInSchema = z.object({ in: z.boolean(), cents: cents.nullable().optional() });
/**
 * Admins only: someone's pledge (pledge pools) or opt-in (opt-in splits), at any time. in: false
 * withdraws the pledge or opts them out; cents as in optInSchema (a pledge needs an amount).
 */
export const memberSchema = z.object({ in: z.boolean(), cents: cents.nullable().optional() });
/** Admins only: records that someone paid the collector (cash at camp, say): it counts at once. */
export const recordPaymentSchema = z.object({
  userId: id,
  /** Left out: everything they have left to pay on the pool. */
  cents: cents.optional(),
  app: z.enum(PAY_APPS).optional(),
});
/** The final cost (left out for pledge pools: their total is what was pledged). */
export const boughtSchema = z.object({ finalCents: cents.optional() });
export const collectorSchema = z.object({ userId: id });
export const forgiveSchema = z.object({ userId: id, cents: cents.optional() });

export const createPaymentSchema = z.object({
  tripId: id,
  /** pay: a share or pledge to its collector. refund: a collector paying back an overpayment. */
  kind: z.enum(['pay', 'refund']).default('pay'),
  /** Who gets the money (and taps Received). */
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

// ---- Chat (requirements §8) ----

const messageText = z.string().transform((input, ctx) => {
  const r = checkMessageText(input);
  if (r.ok) return r.value;
  ctx.addIssue({ code: 'custom', message: r.error, input });
  return z.NEVER;
});

const oneLineOf = (label: string, max: number) =>
  z.string().transform((input, ctx) => {
    const s = cleanLine(input);
    if (!s) ctx.addIssue({ code: 'custom', message: `Enter the ${label}.`, input });
    else if ([...s].length > max)
      ctx.addIssue({
        code: 'custom',
        message: `Keep the ${label} under ${max + 1} characters.`,
        input,
      });
    else if (FORBIDDEN_CHARS.test(s))
      ctx.addIssue({ code: 'custom', message: `The ${label} has characters we can't use.`, input });
    else return s;
    return z.NEVER;
  });

/** The phone's own id for a message, so a retried send is recognized (any 8–64 safe chars). */
const clientId = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);
const reaction = z
  .string()
  .min(1)
  .max(REACTION_MAX_CHARS * 4)
  .refine((s) => [...s].length <= REACTION_MAX_CHARS && !/[\s<>]/.test(s), {
    message: 'That isn’t a reaction.',
  });

const giphyGif = z.object({
  source: z.literal('giphy'),
  id: z.string().regex(/^[A-Za-z0-9]{1,64}$/),
  title: z.string().max(200).default(''),
  /** Only GIPHY's own addresses (checked again on the server against the configured base). */
  url: z.url({ protocol: /^https?$/ }).max(500),
  mp4: z
    .url({ protocol: /^https?$/ })
    .max(500)
    .nullable()
    .default(null),
  width: z.number().int().min(1).max(4000),
  height: z.number().int().min(1).max(4000),
});
const houseGif = z.object({ source: z.literal('house'), id });

export const sendMessageSchema = z
  .object({
    clientId,
    /** When it was written (late messages go back there; clamped by the server). */
    writtenAt: z.number().int().positive().optional(),
    text: messageText.default(''),
    /** People mentioned by name (the text holds "@Nickname" for each). */
    mentions: z.array(id).max(50).default([]),
    replyTo: id.optional(),
    /** A reply in this thread (the thread's first message, or any reply in it). */
    threadId: id.optional(),
    /** A thread reply that also shows in the main chat. */
    alsoInChat: z.boolean().default(false),
    /** Finished uploads (photos and videos) to attach, in order. */
    uploads: z
      .array(
        z.object({
          id,
          caption: z.string().max(500).default(''),
        }),
      )
      .max(ATTACHMENTS_MAX)
      .default([]),
    addToMedia: z.boolean().default(false),
    voice: z
      .object({
        upload: id,
        durationMs: z
          .number()
          .int()
          .min(300)
          .max(VOICE_MAX_MS + 2000),
        peaks: z.array(z.number().min(0).max(1)).max(VOICE_PEAKS),
      })
      .optional(),
    gif: z.discriminatedUnion('source', [giphyGif, houseGif]).optional(),
    sticker: id.optional(),
    poll: z
      .object({
        question: oneLineOf('question', POLL_QUESTION_MAX),
        options: z
          .array(oneLineOf('option', POLL_OPTION_MAX))
          .min(POLL_OPTIONS_MIN)
          .max(POLL_OPTIONS_MAX),
      })
      .optional(),
    location: z
      .object({
        minutes: z.union([z.literal(15), z.literal(60), z.null()]),
        lat: z.number().min(-90).max(90),
        lon: z.number().min(-180).max(180),
        accuracyM: z.number().min(0).max(100_000).nullable().default(null),
      })
      .optional(),
  })
  .refine(
    (m) => {
      const extras = [
        m.uploads.length > 0,
        !!m.voice,
        !!m.gif,
        !!m.sticker,
        !!m.poll,
        !!m.location,
      ];
      return extras.filter(Boolean).length <= 1 && (m.text.length > 0 || extras.some(Boolean));
    },
    { message: 'Write something, or attach one thing.' },
  )
  .refine((m) => !(m.voice || m.sticker || m.poll || m.location || m.gif) || !m.text, {
    message: 'Voice notes, GIFs, stickers, polls and locations go without text.',
  });

export const editMessageSchema = z.object({
  text: messageText.refine((s) => s.length > 0, { message: 'Write something.' }),
  mentions: z.array(id).max(50).default([]),
});

export const reactSchema = z.object({ emoji: reaction, on: z.boolean() });
export const voteSchema = z.object({
  optionId: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,32}$/)
    .nullable(),
});
export const readSchema = z.object({ seq: z.number().int().min(0) });

export const messagesQuerySchema = z.object({
  /** "<writtenAt>.<seq>" of a message: load the ones before or after it. */
  before: z.string().max(40).optional(),
  after: z.string().max(40).optional(),
  /** Load the page around this message (jumping to a pin, search result or the first unread). */
  around: id.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(MESSAGES_PAGE),
});
export const changesQuerySchema = z.object({ since: z.coerce.number().int().min(0) });

export const muteSchema = z.object({
  /** ms since 1970, 'forever', or null to unmute. */
  until: z.union([z.number().int().positive(), z.literal('forever'), z.null()]),
  mentionsOnly: z.boolean(),
});

export const locationUpdateSchema = z.object({
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
  accuracyM: z.number().min(0).max(100_000).nullable().default(null),
});

export const assetQuerySchema = z.object({
  kind: z.enum(['emoji', 'sticker', 'gif']),
  /** Emoji: the shortcode (EMOJI_NAME_PATTERN). Stickers and GIFs: a title. */
  name: z.string().max(ASSET_NAME_MAX),
  width: z.coerce.number().int().min(1).max(4000),
  height: z.coerce.number().int().min(1).max(4000),
});

export const createUploadSchema = z.object({
  purpose: z.enum(['chat', 'voice', 'media']),
  mime: z.string().max(100),
  size: z.number().int().min(1),
  /** Media uploads: the trip it goes to (the uploader must be able to upload there). */
  tripId: id.optional(),
  /** Media uploads: the file's name, kept for downloads. */
  name: z.string().max(255).optional(),
  /** Pictures and videos: their size and length, from the phone. */
  width: z.number().int().min(1).max(20_000).optional(),
  height: z.number().int().min(1).max(20_000).optional(),
  durationMs: z
    .number()
    .int()
    .min(0)
    .max(24 * 3_600_000)
    .optional(),
});
export const uploadPieceQuerySchema = z.object({ offset: z.coerce.number().int().min(0) });

export const searchQuerySchema = z.object({
  q: z.string().trim().min(1).max(100),
  kind: z.enum(['all', 'chat', 'money', 'people', 'media', 'prizes']).default('all'),
});

/** Admins move the guest chat window's last day (null: back to a week after the trip). */
export const guestChatEndSchema = z.object({ guestChatEnd: dateSchema.nullable() });

// ---- Media (design/briefs/MEDIA-BUILD.md) ----

const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const hashtagList = z
  .array(z.string().max(HASHTAG_MAX + 2))
  .max(HASHTAGS_PER_ITEM_MAX)
  .default([]);
export const captionSchema = fromCheck(checkCaption);

export const mediaQuerySchema = z.object({ trip: id.optional() });
export const mediaCheckSchema = z.object({
  tripId: id,
  hashes: z.array(sha256).min(1).max(200),
});
/** A finished upload becomes a Media item (one per upload; repeating it returns the same). */
export const createMediaSchema = z.object({
  tripId: id,
  uploadId: id,
  caption: captionSchema.default(''),
  tags: z.array(id).max(TAGS_PER_ITEM_MAX).default([]),
  hashtags: hashtagList,
  /** The phone's File.lastModified: a hint when the file has no capture date. */
  lastModified: z.number().int().positive().optional(),
  /** The phone's SHA-256 of the file, when it worked one out. */
  sha256: sha256.optional(),
});
export const editMediaSchema = z.object({
  caption: captionSchema.optional(),
  hashtags: hashtagList.optional(),
});
export const mediaTagSchema = z.object({ userId: id, on: z.boolean() });
export const mediaFavoriteSchema = z.object({ on: z.boolean() });
export const mediaHiddenSchema = z.object({ hidden: z.boolean() });
export const mediaCommentSchema = z.object({ body: fromCheck(checkMediaComment) });
export const takedownSchema = z.object({ reason: fromCheck(checkTakedownReason).default('') });
export const resolveTakedownSchema = z.object({ outcome: z.literal('kept') });
export const shareMediaSchema = z.object({
  clientId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
  text: messageText.default(''),
});
export const mediaZipQuerySchema = z.object({
  trip: id,
  /** Comma-separated ids; none = the whole trip. */
  ids: z
    .string()
    .max(MEDIA_ZIP_PICK_MAX * 65)
    .optional()
    .transform((s) => (s ? s.split(',').filter(Boolean) : [])),
});
export const coverFromMediaSchema = z.object({
  mediaId: id,
  /** The photo's average colour from the phone; the server prefers the one it worked out. */
  accent: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .optional(),
});

// ---- Prizes (design/briefs/PRIZES-BUILD.md) ----

const categoryKinds = z.enum(['any', 'people', 'media', 'message']);
export const prizesQuerySchema = z.object({ trip: id.optional() });
export const categorySchema = z.object({
  tripId: id,
  name: fromCheck(checkCategoryName),
  description: fromCheck(checkCategoryDescription).default(''),
  emoji: fromCheck(checkCategoryEmoji),
  loser: z.boolean().default(false),
  kinds: categoryKinds.default('any'),
  crown: z.boolean().default(false),
  /** Added from a member's suggestion (it leaves the suggestions). */
  suggestionId: id.optional(),
});
export const editCategorySchema = z.object({
  name: fromCheck(checkCategoryName).optional(),
  description: fromCheck(checkCategoryDescription).optional(),
  emoji: fromCheck(checkCategoryEmoji).optional(),
  loser: z.boolean().optional(),
  kinds: categoryKinds.optional(),
  crown: z.boolean().optional(),
});
export const categoryOrderSchema = z.object({
  tripId: id,
  ids: z.array(id).min(1).max(CATEGORIES_MAX),
});
export const suggestionSchema = z.object({
  tripId: id,
  name: fromCheck(checkCategoryName),
  description: fromCheck(checkCategoryDescription).default(''),
  emoji: fromCheck(checkCategoryEmoji),
});
export const plusOneSchema = z.object({ on: z.boolean() });
export const finalizeSchema = z.object({ finalized: z.boolean() });
/** Organizers and admins move the close time (null: back to the default, 10 PM the night before the end). */
export const votingCloseSchema = z.object({ closesAt: z.number().int().positive().nullable() });
/** A vote: a nominee, or skip the category, or clear (back to not voted). */
export const prizeVoteSchema = z.union([
  z.object({ nomineeId: id }),
  z.object({ skip: z.literal(true) }),
  z.object({ clear: z.literal(true) }),
]);
const evidenceInput = z.object({
  reason: fromCheck(checkReason).optional(),
  mediaIds: z.array(id).max(EVIDENCE_BATCH_MAX).default([]),
  messageIds: z.array(id).max(EVIDENCE_BATCH_MAX).default([]),
});
export const nomineeSchema = z.object({
  kind: z.enum(['person', 'team', 'writein', 'media', 'message']),
  /** person: one id; team: TEAM_MIN to TEAM_MAX ids. */
  userIds: z.array(id).max(TEAM_MAX).default([]),
  /** A write-in's "who or what". */
  name: fromCheck(checkWriteIn).optional(),
  forText: fromCheck(checkNomineeFor).default(''),
  mediaId: id.optional(),
  messageId: id.optional(),
  /** Optional evidence added with it. */
  evidence: evidenceInput.optional(),
});
export const evidenceSchema = evidenceInput;
/** "Use as prize evidence": one or more photos/videos (or a message) to several nominees at once is not allowed; one nominee per call. */
export const prizeTargetsQuerySchema = z.object({
  mediaId: id.optional(),
  /** Several photos and videos at once (Media's select mode), comma-separated: evidence only. */
  mediaIds: z
    .string()
    .max(EVIDENCE_BATCH_MAX * 65)
    .optional()
    .transform((s) => (s ? [...new Set(s.split(',').filter(Boolean))] : []))
    .pipe(z.array(id).max(EVIDENCE_BATCH_MAX)),
  messageId: id.optional(),
});
export const prizePickQuerySchema = z.object({
  trip: id,
  kind: z.enum(['media', 'message', 'people']),
  q: z.string().trim().max(100).optional(),
  /** Nominating lists only others' photos and messages; evidence may use the viewer's own. */
  purpose: z.enum(['nominate', 'evidence']).default('nominate'),
});
export const ceremonyQuerySchema = z.object({ trip: id.optional() });
export const ceremonyStepSchema = z.object({ action: z.enum(['next', 'back', 'finish']) });
export const tvJoinSchema = z.object({ code: z.string().trim().min(1).max(20) });
