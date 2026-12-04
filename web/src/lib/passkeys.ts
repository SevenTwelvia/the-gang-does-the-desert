import {
  WebAuthnAbortService,
  browserSupportsWebAuthn,
  browserSupportsWebAuthnAutofill,
  startAuthentication,
  startRegistration,
  type AuthenticationResponseJSON,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/browser';
import { ApiError } from '../api/client';

export interface CreationChallenge {
  challengeId: string;
  options: PublicKeyCredentialCreationOptionsJSON;
}

export interface RequestChallenge {
  challengeId: string;
  options: PublicKeyCredentialRequestOptionsJSON;
}

export function passkeysSupported(): boolean {
  return browserSupportsWebAuthn();
}

export function autofillSupported(): Promise<boolean> {
  return browserSupportsWebAuthnAutofill();
}

/** Thrown when someone closes the passkey prompt: not an error worth shouting about. */
export class PasskeyCancelled extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PasskeyCancelled';
  }
}

function translate(err: unknown, making: boolean): Error {
  if (err instanceof ApiError) return err;
  const e = err as { name?: string; code?: string };
  if (e?.name === 'AbortError' || e?.code === 'ERROR_CEREMONY_ABORTED') {
    return new PasskeyCancelled('');
  }
  if (e?.name === 'NotAllowedError') {
    return new PasskeyCancelled(
      making
        ? 'No passkey was made. Try again, or use a password instead.'
        : 'No passkey was used. Try again, or use your password.',
    );
  }
  if (e?.code === 'ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED' || e?.name === 'InvalidStateError') {
    return new Error('This device already has a passkey for your account.');
  }
  if (
    e?.name === 'SecurityError' ||
    e?.code === 'ERROR_INVALID_DOMAIN' ||
    e?.code === 'ERROR_INVALID_RP_ID'
  ) {
    return new Error(
      'Passkeys don’t work on this address. Open the app from its https:// address.',
    );
  }
  return new Error(
    making
      ? 'Your device couldn’t make a passkey. Try again, or use a password instead.'
      : 'The passkey didn’t work. Try again, or use your password.',
  );
}

/** Makes a passkey: asks the server for a challenge, lets the phone sign it, sends it back. */
export async function makePasskey<T>(
  getChallenge: () => Promise<CreationChallenge>,
  finish: (challengeId: string, response: RegistrationResponseJSON) => Promise<T>,
): Promise<T> {
  const { challengeId, options } = await getChallenge();
  let response: RegistrationResponseJSON;
  try {
    response = await startRegistration({ optionsJSON: options });
  } catch (err) {
    throw translate(err, true);
  }
  return finish(challengeId, response);
}

/** Signs in (or confirms it’s you) with a passkey. */
export async function checkPasskey<T>(
  getChallenge: () => Promise<RequestChallenge>,
  finish: (challengeId: string, response: AuthenticationResponseJSON) => Promise<T>,
  opts: { autofill?: boolean } = {},
): Promise<T> {
  const { challengeId, options } = await getChallenge();
  let response: AuthenticationResponseJSON;
  try {
    response = await startAuthentication({
      optionsJSON: options,
      useBrowserAutofill: opts.autofill ?? false,
    });
  } catch (err) {
    throw translate(err, false);
  }
  return finish(challengeId, response);
}

/** Stops a waiting passkey prompt (e.g. the autofill one when leaving the sign-in screen). */
export function cancelPasskeyPrompt(): void {
  WebAuthnAbortService.cancelCeremony();
}
