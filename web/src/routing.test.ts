import { describe, expect, it } from 'vitest';
import type { Bootstrap, Me } from '@dg/shared/client';
import { redirectFor } from './routing';

const me = (over: Partial<Me> = {}): Me =>
  ({
    id: 'u1',
    nickname: 'Dustin',
    firstName: 'Dustin',
    lastName: 'Hale',
    onboardingStep: 'done',
    needsCredential: false,
    ...over,
  }) as Me;

const boot = (over: Partial<Bootstrap> = {}): Bootstrap => ({
  setupRequired: false,
  me: null,
  secureContext: true,
  version: 'test',
  serverTime: 0,
  ...over,
});

describe('redirectFor', () => {
  it('sends a fresh install to setup, and nowhere else', () => {
    const b = boot({ setupRequired: true });
    expect(redirectFor(b, '/')).toBe('/setup');
    expect(redirectFor(b, '/sign-in')).toBe('/setup');
    expect(redirectFor(b, '/i/abcdefgh12345678')).toBe('/setup');
    expect(redirectFor(b, '/setup')).toBeNull();
    expect(redirectFor(b, '/setup/account')).toBeNull();
  });

  it('closes setup once it is done', () => {
    expect(redirectFor(boot(), '/setup')).toBe('/sign-in');
    expect(redirectFor(boot({ me: me() }), '/setup/account')).toBe('/');
  });

  it('lets signed-out people sign in or follow an invite', () => {
    const b = boot();
    expect(redirectFor(b, '/')).toBe('/sign-in');
    expect(redirectFor(b, '/settings')).toBe('/sign-in');
    expect(redirectFor(b, '/sign-in')).toBeNull();
    expect(redirectFor(b, '/i/abcdefgh12345678')).toBeNull();
    expect(redirectFor(b, '/i/abcdefgh12345678/account')).toBeNull();
  });

  it('moves on from the invite once the account exists', () => {
    const fresh = boot({ me: me({ onboardingStep: 'profile' }) });
    expect(redirectFor(fresh, '/i/abcdefgh12345678/account')).toBe('/welcome/profile');
    const done = boot({ me: me() });
    expect(redirectFor(done, '/i/abcdefgh12345678/account')).toBe('/');
    // The invite screen itself explains that they're already in.
    expect(redirectFor(done, '/i/abcdefgh12345678')).toBeNull();
  });

  it('walks new accounts through onboarding, allowing steps already reached', () => {
    const b = boot({ me: me({ onboardingStep: 'install' }) });
    expect(redirectFor(b, '/')).toBe('/welcome/install');
    expect(redirectFor(b, '/welcome/profile')).toBeNull();
    expect(redirectFor(b, '/welcome/install')).toBeNull();
    expect(redirectFor(b, '/welcome/notifications')).toBe('/welcome/install');
    expect(redirectFor(b, '/sign-in')).toBe('/welcome/install');
  });

  it('opens the app (with the tour) after the last step', () => {
    const b = boot({ me: me({ onboardingStep: 'tour' }) });
    expect(redirectFor(b, '/')).toBeNull();
    expect(redirectFor(b, '/welcome/notifications')).toBe('/');
    expect(redirectFor(b, '/sign-in')).toBe('/');
  });

  it('lets anyone open the TV page, signed in or out, mid-onboarding too', () => {
    expect(redirectFor(boot(), '/tv')).toBeNull();
    expect(redirectFor(boot({ me: me() }), '/tv')).toBeNull();
    expect(redirectFor(boot({ me: me({ onboardingStep: 'profile' }) }), '/tv')).toBeNull();
    expect(redirectFor(boot({ me: me({ needsCredential: true }) }), '/tv')).toBeNull();
    // Only the page itself: nothing under it.
    expect(redirectFor(boot(), '/tv/other')).toBe('/sign-in');
  });

  it('asks for a new passkey or password after a recovery code', () => {
    const b = boot({ me: me({ needsCredential: true }) });
    expect(redirectFor(b, '/')).toBe('/recover/finish');
    expect(redirectFor(b, '/recover/finish')).toBeNull();
    expect(redirectFor(boot({ me: me() }), '/recover/finish')).toBe('/');
  });
});
