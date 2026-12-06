import type { Bootstrap, OnboardingStep } from '@dg/shared/client';

/** The onboarding screens after the account exists (step 1 is creating it). */
export const WELCOME_PATHS = {
  profile: '/welcome/profile',
  install: '/welcome/install',
  notifications: '/welcome/notifications',
} as const;

const WELCOME_ORDER: OnboardingStep[] = ['profile', 'install', 'notifications', 'tour', 'done'];

export function stepIndex(step: OnboardingStep): number {
  return WELCOME_ORDER.indexOf(step);
}

const isUnder = (path: string, base: string) => path === base || path.startsWith(`${base}/`);

/**
 * Where someone may be, given who they are. Returns a path to send them to, or null to stay.
 * - A fresh install only offers setup.
 * - Signed out: sign-in and invite links.
 * - After a recovery code: make a new passkey or password first.
 * - New accounts go through the onboarding steps (and may go back to earlier ones).
 * - The ceremony's TV page (/tv) is for anyone: it has its own TV sign-in, not an account.
 */
export function redirectFor(b: Bootstrap, path: string): string | null {
  const setup = isUnder(path, '/setup');
  const invite = path.startsWith('/i/');
  // The invite's first screen; the account form is under it.
  const inviteLanding = /^\/i\/[^/]+$/.test(path);
  const signIn = path === '/sign-in';

  if (b.setupRequired) return setup ? null : '/setup';
  if (path === '/tv') return null;
  const me = b.me;
  if (setup) return me ? '/' : '/sign-in';
  if (!me) return signIn || invite ? null : '/sign-in';
  // A signed-in person opening an invite link sees a note on that screen. The account form is
  // left behind once the account exists, for the next onboarding step.
  if (inviteLanding) return null;

  if (me.needsCredential) return path === '/recover/finish' ? null : '/recover/finish';
  if (path === '/recover/finish') return '/';

  const current = stepIndex(me.onboardingStep);
  const welcome = Object.entries(WELCOME_PATHS) as Array<[OnboardingStep, string]>;
  const onWelcome = welcome.find(([, p]) => p === path);
  if (current < stepIndex('tour')) {
    if (onWelcome && stepIndex(onWelcome[0]) <= current) return null;
    return WELCOME_PATHS[me.onboardingStep as keyof typeof WELCOME_PATHS];
  }
  if (onWelcome || signIn || invite) return '/';
  return null;
}
