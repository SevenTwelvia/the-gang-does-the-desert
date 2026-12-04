import crypto from 'node:crypto';
import { isoCBOR } from '@simplewebauthn/server/helpers';
import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
} from '@simplewebauthn/server';

/**
 * A software passkey authenticator for tests: makes ES256 passkeys and signs sign-in
 * challenges exactly like a phone would (with user verification), minus the Face ID.
 */
interface Cred {
  id: Buffer;
  key: crypto.KeyObject;
  rpId: string;
  userHandle: string;
  counter: number;
}

const b64 = (b: Buffer | Uint8Array) => Buffer.from(b).toString('base64url');
const sha = (b: Buffer | string) => crypto.createHash('sha256').update(b).digest();

const FLAG_UP = 0x01;
const FLAG_UV = 0x04;
const FLAG_BE = 0x08;
const FLAG_BS = 0x10;
const FLAG_AT = 0x40;

export class SoftAuthenticator {
  readonly creds: Cred[] = [];
  /** Synced passkeys (iCloud Keychain-style) start their counter at zero forever. */
  constructor(private readonly synced = true) {}

  create(
    options: PublicKeyCredentialCreationOptionsJSON,
    origin: string,
  ): RegistrationResponseJSON {
    const rpId = options.rp.id!;
    for (const ex of options.excludeCredentials ?? []) {
      if (this.creds.some((c) => b64(c.id) === ex.id))
        throw new Error('InvalidStateError: already registered');
    }
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const jwk = publicKey.export({ format: 'jwk' });
    const cose = new Map<number, number | Uint8Array>([
      [1, 2],
      [3, -7],
      [-1, 1],
      [-2, Buffer.from(jwk.x!, 'base64url')],
      [-3, Buffer.from(jwk.y!, 'base64url')],
    ]);
    const id = crypto.randomBytes(16);
    const flags = FLAG_UP | FLAG_UV | FLAG_AT | (this.synced ? FLAG_BE | FLAG_BS : 0);
    const counter = this.synced ? 0 : 1;
    const len = Buffer.alloc(2);
    len.writeUInt16BE(id.length);
    const authData = Buffer.concat([
      sha(rpId),
      Buffer.from([flags]),
      u32(counter),
      Buffer.alloc(16), // AAGUID: none
      len,
      id,
      Buffer.from(isoCBOR.encode(cose)),
    ]);
    const attestationObject = isoCBOR.encode(
      new Map<string, unknown>([
        ['fmt', 'none'],
        ['attStmt', new Map()],
        ['authData', new Uint8Array(authData)],
      ]) as never,
    );
    this.creds.push({ id, key: privateKey, rpId, userHandle: options.user.id, counter });
    const clientData = {
      type: 'webauthn.create',
      challenge: options.challenge,
      origin,
      crossOrigin: false,
    };
    return {
      id: b64(id),
      rawId: b64(id),
      type: 'public-key',
      response: {
        clientDataJSON: b64(Buffer.from(JSON.stringify(clientData))),
        attestationObject: b64(attestationObject),
        transports: ['internal', 'hybrid'],
      },
      clientExtensionResults: {},
      authenticatorAttachment: 'platform',
    };
  }

  get(
    options: PublicKeyCredentialRequestOptionsJSON,
    origin: string,
    opts: { credentialId?: string; rpIdOverride?: string; skipUserVerification?: boolean } = {},
  ): AuthenticationResponseJSON {
    const allowed = options.allowCredentials?.map((c) => c.id);
    const cred = this.creds.find(
      (c) =>
        (opts.rpIdOverride ? true : c.rpId === options.rpId) &&
        (!opts.credentialId || b64(c.id) === opts.credentialId) &&
        (!allowed?.length || allowed.includes(b64(c.id))),
    );
    if (!cred) throw new Error('NotAllowedError: no matching passkey');
    if (!this.synced) cred.counter++;
    const authData = Buffer.concat([
      sha(opts.rpIdOverride ?? cred.rpId),
      Buffer.from([
        FLAG_UP | (opts.skipUserVerification ? 0 : FLAG_UV) | (this.synced ? FLAG_BE | FLAG_BS : 0),
      ]),
      u32(cred.counter),
    ]);
    const clientDataJSON = Buffer.from(
      JSON.stringify({
        type: 'webauthn.get',
        challenge: options.challenge,
        origin,
        crossOrigin: false,
      }),
    );
    const signature = crypto.sign(
      'sha256',
      Buffer.concat([authData, sha(clientDataJSON)]),
      cred.key,
    );
    return {
      id: b64(cred.id),
      rawId: b64(cred.id),
      type: 'public-key',
      response: {
        clientDataJSON: b64(clientDataJSON),
        authenticatorData: b64(authData),
        signature: b64(signature),
        userHandle: cred.userHandle,
      },
      clientExtensionResults: {},
      authenticatorAttachment: 'platform',
    };
  }
}

function u32(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
}
