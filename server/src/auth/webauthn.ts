import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type AuthenticatorTransport,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { APP_NAME, type PasskeyInfo } from '@dg/shared';
import type { DB } from '../db';
import { HttpError } from '../http/errors';
import type { RequestOrigin } from '../http/origin';
import { newId } from '../util/crypto';

/**
 * Passkeys (WebAuthn). Each passkey is bound to the host name it was made on (its "relying
 * party"), which here is whatever address the person used (decision F3). Every ceremony is
 * tied to the origin it started on, and needs Face ID, a fingerprint or the device PIN.
 */

/** EdDSA, ES256, RS256: what phones, laptops and security keys use. */
const ALGORITHMS = [-8, -7, -257];
const CHALLENGE_MS = 5 * 60_000;

export type ChallengePurpose = 'register' | 'signin' | 'add-passkey' | 'reauth';

export interface ChallengeRow {
  id: string;
  challenge: string;
  purpose: ChallengePurpose;
  user_id: string | null;
  session_id: string | null;
  data: string;
  rp_id: string;
  origin: string;
  created_at: number;
  expires_at: number;
}

export interface PasskeyRow {
  id: string;
  user_id: string;
  public_key: Buffer;
  counter: number;
  transports: string;
  device_type: string;
  backed_up: 0 | 1;
  rp_id: string;
  aaguid: string | null;
  name: string;
  created_at: number;
  last_used_at: number | null;
}

function saveChallenge(
  db: DB,
  c: {
    challenge: string;
    purpose: ChallengePurpose;
    userId?: string | null;
    sessionId?: string | null;
    data?: unknown;
    origin: RequestOrigin;
  },
  now: number,
): string {
  const id = newId();
  db.prepare(
    `INSERT INTO webauthn_challenges (id, challenge, purpose, user_id, session_id, data, rp_id, origin, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    c.challenge,
    c.purpose,
    c.userId ?? null,
    c.sessionId ?? null,
    JSON.stringify(c.data ?? {}),
    c.origin.hostname,
    c.origin.origin,
    now,
    now + CHALLENGE_MS,
  );
  return id;
}

/** Fetches and deletes a pending ceremony (each can be used once). */
export function takeChallenge(
  db: DB,
  id: unknown,
  purpose: ChallengePurpose,
  origin: RequestOrigin,
  now: number,
): ChallengeRow {
  const row =
    typeof id === 'string'
      ? (db.prepare('SELECT * FROM webauthn_challenges WHERE id = ?').get(id) as
          ChallengeRow | undefined)
      : undefined;
  if (row) db.prepare('DELETE FROM webauthn_challenges WHERE id = ?').run(row.id);
  if (!row || row.purpose !== purpose || row.expires_at <= now || row.origin !== origin.origin) {
    throw new HttpError(400, 'passkey_failed', 'That took too long or was interrupted. Try again.');
  }
  return row;
}

export async function startRegistration(
  db: DB,
  args: {
    origin: RequestOrigin;
    purpose: 'register' | 'add-passkey';
    userId: string;
    userName: string;
    displayName: string;
    exclude: PasskeyRow[];
    sessionId?: string;
    data?: unknown;
  },
  now: number,
): Promise<{ challengeId: string; options: PublicKeyCredentialCreationOptionsJSON }> {
  const options = await generateRegistrationOptions({
    rpName: APP_NAME,
    rpID: args.origin.hostname,
    userName: args.userName,
    userID: new TextEncoder().encode(args.userId),
    userDisplayName: args.displayName,
    attestationType: 'none',
    excludeCredentials: args.exclude
      .filter((p) => p.rp_id === args.origin.hostname)
      .map((p) => ({ id: p.id, transports: JSON.parse(p.transports) as AuthenticatorTransport[] })),
    // Discoverable passkeys so people can sign in without typing a username.
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    supportedAlgorithmIDs: ALGORITHMS,
    timeout: CHALLENGE_MS,
  });
  const challengeId = saveChallenge(
    db,
    {
      challenge: options.challenge,
      purpose: args.purpose,
      userId: args.userId,
      sessionId: args.sessionId ?? null,
      data: args.data,
      origin: args.origin,
    },
    now,
  );
  return { challengeId, options };
}

export interface NewPasskey {
  id: string;
  publicKey: Uint8Array;
  counter: number;
  transports: string[];
  deviceType: string;
  backedUp: boolean;
  aaguid: string | null;
}

export async function finishRegistration(
  row: ChallengeRow,
  response: unknown,
  origin: RequestOrigin,
): Promise<NewPasskey> {
  try {
    const result = await verifyRegistrationResponse({
      response: response as RegistrationResponseJSON,
      expectedChallenge: row.challenge,
      expectedOrigin: origin.origin,
      expectedRPID: row.rp_id,
      requireUserVerification: true,
      supportedAlgorithmIDs: ALGORITHMS,
    });
    if (!result.verified) throw new Error('not verified');
    const info = result.registrationInfo;
    return {
      id: info.credential.id,
      publicKey: info.credential.publicKey,
      counter: info.credential.counter,
      transports: info.credential.transports ?? [],
      deviceType: info.credentialDeviceType,
      backedUp: info.credentialBackedUp,
      aaguid: info.aaguid === '00000000-0000-0000-0000-000000000000' ? null : info.aaguid,
    };
  } catch {
    throw new HttpError(400, 'passkey_failed', "The passkey couldn't be saved. Try again.");
  }
}

export function insertPasskey(
  db: DB,
  p: NewPasskey & { userId: string; rpId: string; name: string },
  now: number,
): void {
  db.prepare(
    `INSERT INTO passkeys (id, user_id, public_key, counter, transports, device_type, backed_up, rp_id, aaguid, name, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    p.id,
    p.userId,
    Buffer.from(p.publicKey),
    p.counter,
    JSON.stringify(p.transports),
    p.deviceType,
    p.backedUp ? 1 : 0,
    p.rpId,
    p.aaguid,
    p.name,
    now,
  );
}

export async function startAuthentication(
  db: DB,
  args: {
    origin: RequestOrigin;
    purpose: 'signin' | 'reauth';
    userId?: string;
    sessionId?: string;
    allow?: PasskeyRow[];
  },
  now: number,
): Promise<{ challengeId: string; options: PublicKeyCredentialRequestOptionsJSON }> {
  const options = await generateAuthenticationOptions({
    rpID: args.origin.hostname,
    userVerification: 'required',
    timeout: CHALLENGE_MS,
    allowCredentials: args.allow
      ?.filter((p) => p.rp_id === args.origin.hostname)
      .map((p) => ({ id: p.id, transports: JSON.parse(p.transports) as AuthenticatorTransport[] })),
  });
  const challengeId = saveChallenge(
    db,
    {
      challenge: options.challenge,
      purpose: args.purpose,
      userId: args.userId ?? null,
      sessionId: args.sessionId ?? null,
      origin: args.origin,
    },
    now,
  );
  return { challengeId, options };
}

/** Verifies a sign-in assertion. Returns the passkey row it used (counter already updated). */
export async function finishAuthentication(
  db: DB,
  row: ChallengeRow,
  response: unknown,
  origin: RequestOrigin,
  now: number,
): Promise<PasskeyRow> {
  const r = response as AuthenticationResponseJSON | undefined;
  const passkey =
    r && typeof r.id === 'string'
      ? (db.prepare('SELECT * FROM passkeys WHERE id = ?').get(r.id) as PasskeyRow | undefined)
      : undefined;
  if (!passkey || passkey.rp_id !== row.rp_id) {
    throw new HttpError(
      400,
      'passkey_unknown',
      "This passkey isn't set up here. Passkeys only work on the address they were made on — try your password, or ask an admin for a recovery code.",
    );
  }
  // A discoverable credential reports whose it is; it must match the stored owner.
  const handle = r?.response?.userHandle;
  if (handle && Buffer.from(handle, 'base64url').toString('utf8') !== passkey.user_id) {
    throw new HttpError(400, 'passkey_failed', "That passkey didn't check out. Try again.");
  }
  try {
    const result = await verifyAuthenticationResponse({
      response: r!,
      expectedChallenge: row.challenge,
      expectedOrigin: origin.origin,
      expectedRPID: row.rp_id,
      requireUserVerification: true,
      credential: {
        id: passkey.id,
        publicKey: new Uint8Array(passkey.public_key),
        counter: passkey.counter,
        transports: JSON.parse(passkey.transports) as AuthenticatorTransport[],
      },
    });
    if (!result.verified) throw new Error('not verified');
    db.prepare('UPDATE passkeys SET counter = ?, backed_up = ?, last_used_at = ? WHERE id = ?').run(
      result.authenticationInfo.newCounter,
      result.authenticationInfo.credentialBackedUp ? 1 : 0,
      now,
      passkey.id,
    );
    return passkey;
  } catch {
    throw new HttpError(400, 'passkey_failed', "That passkey didn't check out. Try again.");
  }
}

export function userPasskeys(db: DB, userId: string): PasskeyRow[] {
  return db
    .prepare('SELECT * FROM passkeys WHERE user_id = ? ORDER BY created_at')
    .all(userId) as PasskeyRow[];
}

export function toPasskeyInfo(p: PasskeyRow, hostname: string): PasskeyInfo {
  return {
    id: p.id,
    name: p.name,
    createdAt: p.created_at,
    lastUsedAt: p.last_used_at,
    synced: p.device_type === 'multiDevice',
    host: p.rp_id,
    onThisAddress: p.rp_id === hostname,
  };
}

/** A default name for a new passkey, e.g. "Passkey on iPhone". People can rename it. */
export function defaultPasskeyName(device: string): string {
  return device === 'Unknown device' ? 'Passkey' : `Passkey on ${device}`;
}
