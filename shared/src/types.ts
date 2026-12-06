import type { Reign, Trophy } from './prizes';
import type { NotifyCategory, OnboardingStep, PayApp } from './constants';

/** What lets someone make an account: an invite link, or the first-run setup code. */
export type Ticket = { type: 'invite'; token: string } | { type: 'setup'; code: string };

export type PersonKind = 'member' | 'guest';
export type PersonStatus = 'active' | 'removed' | 'left';
export type Appearance = 'system' | 'light' | 'dark';
/** Lock-screen previews: name and text, name only, or generic. */
export type LockScreenPreview = 'full' | 'name' | 'generic';
export type PayHandles = Partial<Record<PayApp, string>>;
/** Which notification types are on (all start on). */
export type NotifyPrefs = Record<NotifyCategory, boolean>;

/** What everyone in the group can see about a person. Nickname first; real name on tap. */
export interface Person {
  id: string;
  nickname: string;
  firstName: string;
  lastName: string;
  color: string;
  avatarUrl: string | null;
  kind: PersonKind;
  isAdmin: boolean;
  isOwner: boolean;
  status: PersonStatus;
}

export interface NicknameChange {
  id: string;
  oldNickname: string | null;
  newNickname: string;
  changedBy: Pick<Person, 'id' | 'nickname' | 'color' | 'firstName' | 'lastName'> | null;
  createdAt: number;
}

export interface PersonProfile extends Person {
  payHandles: PayHandles;
  nicknameHistory: NicknameChange[];
  joinedAt: number;
  /** Ready photos and videos they uploaded that the viewer can see ("48 uploads"). */
  uploads: number;
  /**
   * Desert Olympics: votes cast across trips (not skips), trophies (newest first), and a crown
   * per crown category they reign in (empty: none).
   */
  votesCast: number;
  trophies: Trophy[];
  reigning: Reign[];
}

export interface PasskeyInfo {
  id: string;
  name: string;
  createdAt: number;
  lastUsedAt: number | null;
  /** Synced passkeys (iCloud Keychain, Google Password Manager) survive a lost phone. */
  synced: boolean;
  /** Passkeys only work on the address they were made on. */
  host: string;
  onThisAddress: boolean;
}

/** The signed-in person, with private details only they (and admins) see. */
export interface Me extends Person {
  username: string;
  payHandles: PayHandles;
  hasPassword: boolean;
  passkeyCount: number;
  onboardingStep: OnboardingStep;
  appearance: Appearance;
  lockScreenPreview: LockScreenPreview;
  notify: NotifyPrefs;
  /** True after a recovery-code sign-in until a new passkey or password is set. */
  needsCredential: boolean;
  /** When this session last proved who it is (sign-in or re-check). */
  recentAuthUntil: number;
  createdAt: number;
}

export interface Bootstrap {
  setupRequired: boolean;
  me: Me | null;
  /** False when the app is opened over plain http on a non-local address. */
  secureContext: boolean;
  version: string;
  serverTime: number;
}

export interface InvitePreview {
  valid: boolean;
  kind?: PersonKind;
  /** Guest invites: the trip they're invited to. */
  trip?: { name: string; startDate: string; endDate: string };
  invitedBy?: Pick<Person, 'nickname' | 'firstName' | 'lastName' | 'color' | 'avatarUrl'>;
  expiresAt?: number;
}

export interface InviteSummary {
  id: string;
  kind: PersonKind;
  /** Guest invites are for one trip. */
  trip: { id: string; name: string } | null;
  createdBy: Pick<Person, 'id' | 'nickname'>;
  createdAt: number;
  expiresAt: number;
  usedAt: number | null;
  usedBy: Pick<Person, 'id' | 'nickname'> | null;
  revokedAt: number | null;
  status: 'pending' | 'used' | 'expired' | 'revoked';
}

export interface CreatedInvite {
  invite: InviteSummary;
  /** The link to share. Shown once: only a fingerprint of it is stored. */
  url: string;
}

export interface AdminMember extends Person {
  username: string;
  createdAt: number;
  lastSeenAt: number | null;
  hasPassword: boolean;
  passkeyCount: number;
  invitedBy: Pick<Person, 'id' | 'nickname'> | null;
}

export interface BlockedAddress {
  address: string;
  reason: string;
  blockedAt: number;
  expiresAt: number;
  strikes: number;
}

export interface SecurityEvent {
  id: string;
  type: string;
  createdAt: number;
  user: Pick<Person, 'id' | 'nickname'> | null;
  actor: Pick<Person, 'id' | 'nickname'> | null;
  data: Record<string, unknown>;
}

export interface SecuritySummary {
  blockedThisWeek: number;
  blocked: BlockedAddress[];
  recentEvents: SecurityEvent[];
}

export interface IssuedRecoveryCode {
  code: string;
  expiresAt: number;
}

export interface RecoverySheet {
  groups: string[];
  checksum: string;
  createdAt: number;
}

/**
 * Alerts about someone's own account (a new sign-in, a recovery code made or used): Home and
 * Settings show these. GET /api/notifications?kind=account lists only these.
 */
export const ACCOUNT_ALERT_TYPES = ['new_device', 'recovery_used', 'account_change'] as const;

/**
 * Money alerts (new pools, payments, reminders): Home shows the newest unread ones.
 * GET /api/notifications?kind=money lists only these, so other alerts can't push them out.
 */
export const MONEY_ALERT_TYPES = [
  'pool_created',
  'money_paid',
  'money_confirmed',
  'money_disputed',
  'money_paid_for_you',
  'money_collector',
  'money_bought',
  'money_forgiven',
  'money_due',
  'money_last_call',
  'money_debt',
  'money_confirm_nudge',
] as const;

/**
 * Media alerts about one photo or video (comments, tags, take-down requests and their outcomes;
 * not the daily digest): the Media screen shows the newest unread ones, so people without push
 * see them too. GET /api/notifications?kind=media lists only these.
 */
export const MEDIA_ALERT_TYPES = [
  'media_comment',
  'media_tagged',
  'media_takedown',
  'media_takedown_done',
] as const;

/**
 * Prize alerts (category 'prizes': voting and results). The Prizes screen shows the newest
 * unread ones. GET /api/notifications?kind=prizes lists only these.
 */
export const PRIZE_ALERT_TYPES = [
  'prize_voting_open',
  'prize_nominated',
  'prize_vote_removed',
  'prize_ceremony',
  'prize_results',
  'prize_won',
] as const;

export interface AppNotification {
  id: string;
  type:
    | 'new_device'
    | 'recovery_used'
    | 'account_change'
    | 'trip_created'
    | 'trip_changed'
    | 'trip_organizer'
    | 'rsvp_nudge'
    | 'trip_reminder'
    | 'weather_alert'
    | 'pool_created'
    | 'money_paid'
    | 'money_confirmed'
    | 'money_disputed'
    | 'money_paid_for_you'
    | 'money_collector'
    | 'money_bought'
    | 'money_forgiven'
    | 'money_due'
    | 'money_last_call'
    | 'money_debt'
    | 'money_confirm_nudge'
    | 'media_digest'
    | 'media_comment'
    | 'media_tagged'
    | 'media_takedown'
    | 'media_takedown_done'
    | 'prize_voting_open'
    | 'prize_nominated'
    | 'prize_vote_removed'
    | 'prize_ceremony'
    | 'prize_results'
    | 'prize_won';
  createdAt: number;
  readAt: number | null;
  data: Record<string, unknown>;
}

export type ApiErrorCode =
  | 'bad_request'
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'rate_limited'
  | 'blocked'
  | 'setup_required'
  | 'setup_done'
  | 'invalid_ticket'
  | 'username_taken'
  | 'weak_password'
  | 'bad_credentials'
  | 'passkey_failed'
  | 'passkey_unknown'
  | 'recent_auth_required'
  | 'last_credential'
  | 'insecure_context'
  | 'unavailable'
  | 'server_error';

export interface ApiErrorBody {
  error: { code: ApiErrorCode; message: string; field?: string };
}

/** Web Push on this device: the server's public key and whether this sign-in has a subscription. */
export interface PushStatus {
  publicKey: string;
  subscribed: boolean;
}
