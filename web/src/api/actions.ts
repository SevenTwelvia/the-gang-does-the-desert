import type { QueryClient } from '@tanstack/react-query';
import type { Me, OnboardingStep, PasskeyInfo } from '@dg/shared/client';
import { clearMediaQueue } from '../lib/mediaQueue';
import { clearOutbox } from '../lib/outbox';
import { makePasskey, type CreationChallenge } from '../lib/passkeys';
import { forgetPushOnThisDevice } from '../lib/push';
import { stepIndex } from '../routing';
import { api } from './client';
import { signedOut } from './queries';

/** Adds a passkey on this device to the signed-in account. */
export function addPasskey() {
  return makePasskey(
    () => api.post<CreationChallenge>('/api/me/passkeys/options'),
    (challengeId, response) =>
      api.post<{ me: Me; passkeys: PasskeyInfo[] }>('/api/me/passkeys/verify', {
        challengeId,
        response,
      }),
  );
}

/** Moves onboarding forward (never back: going back to an earlier step keeps progress). */
export async function advanceOnboarding(me: Me, to: OnboardingStep): Promise<Me> {
  if (stepIndex(to) <= stepIndex(me.onboardingStep)) return me;
  return (await api.patch<{ me: Me }>('/api/me', { onboardingStep: to })).me;
}

/**
 * Signs out this device. Notifications stop here too, and chat messages still waiting to send
 * and Media uploads still queued are dropped, so the next person starts fresh. (A session that simply expired keeps them: they
 * send once the same person signs back in.)
 */
export async function signOut(client: QueryClient): Promise<void> {
  await forgetPushOnThisDevice().catch(() => undefined);
  await api.post('/api/auth/sign-out');
  clearOutbox();
  clearMediaQueue();
  signedOut(client);
}
