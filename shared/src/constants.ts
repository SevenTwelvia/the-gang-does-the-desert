/** The app's full name, shown inside the app. */
export const APP_NAME = 'The Gang Does the Desert';
/** The name under the home-screen icon. */
export const APP_SHORT_NAME = 'Desert Gang';

/** Accent used until a trip cover sets one (taken from the 2028 mockup cover). */
export const DEFAULT_ACCENT = '#BF5522';

export const USERNAME_MIN = 3;
export const USERNAME_MAX = 32;
export const NAME_MAX = 60;
export const NICKNAME_MAX = 32;
export const PASSKEY_NAME_MAX = 40;

/** Backup passwords: at least 12 characters, common and easy-to-guess ones blocked. */
export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 256;

export const SESSION_DAYS = 365;
export const INVITE_DAYS_DEFAULT = 7;
export const INVITE_DAYS_MAX = 30;
export const RECOVERY_CODE_HOURS = 24;
export const RECOVERY_CODE_MAX_ATTEMPTS = 5;
/** Sensitive changes (password, passkeys, username, leaving) need a sign-in this recent. */
export const RECENT_AUTH_MINUTES = 10;

/**
 * Avatar colours (initials in white bold on top). All pass 4.5:1 with white text.
 * New people get the least-used colour so the group stays varied.
 */
export const AVATAR_COLORS = [
  '#9A3412',
  '#1E40AF',
  '#9D174D',
  '#854D0E',
  '#166534',
  '#6B21A8',
  '#155E75',
  '#3F3F46',
  '#7C2D12',
  '#A16207',
  '#0F766E',
  '#44403C',
  '#15803D',
  '#B45309',
  '#BE185D',
  '#1D4ED8',
  '#6D28D9',
] as const;

/** Profile photos are cropped square and resized on the phone before upload. */
export const AVATAR_MAX_PX = 512;
export const AVATAR_MAX_BYTES = 2 * 1024 * 1024;

export const PAY_APPS = ['venmo', 'cashapp', 'paypal', 'zelle', 'applecash'] as const;
export type PayApp = (typeof PAY_APPS)[number];

export const PAY_APP_LABELS: Record<PayApp, string> = {
  venmo: 'Venmo',
  cashapp: 'Cash App',
  paypal: 'PayPal',
  zelle: 'Zelle',
  applecash: 'Apple Cash',
};

/** The onboarding steps, in order, after the account exists. */
export const ONBOARDING_STEPS = ['profile', 'install', 'notifications', 'tour', 'done'] as const;
export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];

/** Notification types each person can mute (account and security alerts can't be muted). */
export const NOTIFY_CATEGORIES = ['chat', 'money', 'prizes', 'media', 'trip', 'weather'] as const;
export type NotifyCategory = (typeof NOTIFY_CATEGORIES)[number];
