import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { APP_NAME, type Me } from '@dg/shared/client';
import { KeyRound } from 'lucide-react';
import { api } from '../api/client';
import { setMe, useBootstrap } from '../api/queries';
import { AppIcon } from '../components/art';
import { Banner, Button, Field, FormError, NavBar, PasswordField } from '../components/ui';
import {
  PasskeyCancelled,
  autofillSupported,
  cancelPasskeyPrompt,
  checkPasskey,
  passkeysSupported,
  type RequestChallenge,
} from '../lib/passkeys';
import { isIOS, isStandalone } from '../lib/platform';
import { shownError } from '../session';
import { InsecureBanner } from './shared';

const passkeySignIn = (autofill: boolean) =>
  checkPasskey(
    () => api.post<RequestChallenge>('/api/auth/passkey/options'),
    (challengeId, response) =>
      api.post<{ me: Me }>('/api/auth/passkey/verify', { challengeId, response }),
    { autofill },
  );

export function SignIn() {
  const client = useQueryClient();
  const boot = useBootstrap().data;
  const secure = boot?.secureContext ?? true;
  const [recovering, setRecovering] = useState(false);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [autofillError, setAutofillError] = useState<string | null>(null);
  const canPasskey = passkeysSupported() && secure;
  const signedIn = (r: { me: Me }) => setMe(client, r.me);

  const passkey = useMutation({ mutationFn: () => passkeySignIn(false), onSuccess: signedIn });
  const withPassword = useMutation({
    mutationFn: () => api.post<{ me: Me }>('/api/auth/password', { username, password }),
    onSuccess: signedIn,
  });
  const recovery = useMutation({
    mutationFn: () => api.post<{ me: Me }>('/api/auth/recovery', { username, code }),
    onSuccess: signedIn,
  });

  // Offer saved passkeys right in the username box (where the browser supports it).
  useEffect(() => {
    if (!canPasskey || recovering) return;
    let active = true;
    void autofillSupported().then((ok) => {
      if (!ok || !active) return;
      passkeySignIn(true)
        .then((r) => active && setMe(client, r.me))
        .catch((err: unknown) => {
          if (active && !(err instanceof PasskeyCancelled)) setAutofillError(shownError(err));
        });
    });
    return () => {
      active = false;
      cancelPasskeyPrompt();
    };
  }, [canPasskey, recovering, client]);

  const resetAll = () => {
    passkey.reset();
    withPassword.reset();
    recovery.reset();
    setAutofillError(null);
  };

  if (recovering) {
    return (
      <main className="screen">
        <NavBar
          back={{ onClick: () => (resetAll(), setRecovering(false)), label: 'Sign in' }}
          title="Recovery code"
          heading={false}
        />
        <div className="stack-sm">
          <h1 className="h1">Use a recovery code</h1>
          <p className="lede">
            Lost your phone or forgot your password? Ask an admin for a one-time code. It works
            once, for 24 hours.
          </p>
        </div>
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            if (username && code) recovery.mutate();
          }}
        >
          <Field
            label="Username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoComplete="username"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            required
          />
          <Field
            label="Recovery code"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            className="input-code"
            placeholder="7HQ2-K9MD"
            autoComplete="one-time-code"
            autoCapitalize="characters"
            autoCorrect="off"
            spellCheck={false}
            required
          />
          <Button type="submit" busy={recovery.isPending} disabled={!username || !code}>
            Sign in with code
          </Button>
          <FormError message={shownError(recovery.error)} />
        </form>
        <p className="footnote">
          After signing in, you’ll make a new passkey or password, and any lost phone is signed out.
        </p>
      </main>
    );
  }

  const error =
    shownError(passkey.error) ?? shownError(withPassword.error) ?? autofillError ?? null;

  return (
    <main className="screen">
      <div className="screen-hero">
        <AppIcon size={88} />
        <p className="footnote">{APP_NAME}</p>
        <h1 className="h1">Sign in</h1>
      </div>
      {!secure ? <InsecureBanner /> : null}
      {isIOS() && isStandalone() ? (
        <Banner tone="info" title="Welcome to the Home Screen app">
          Sign in once more here. After that, you stay signed in.
        </Banner>
      ) : null}
      {canPasskey ? (
        <Button
          icon={<KeyRound size={20} aria-hidden="true" />}
          busy={passkey.isPending}
          onClick={() => {
            resetAll();
            passkey.mutate();
          }}
        >
          Sign in with a passkey
        </Button>
      ) : null}
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          resetAll();
          if (username && password) withPassword.mutate();
        }}
      >
        {canPasskey ? <div className="divider">or use your password</div> : null}
        <Field
          label="Username"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          autoComplete={canPasskey ? 'username webauthn' : 'username'}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          required
        />
        <PasswordField
          label="Password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="current-password"
          required
        />
        <Button
          type="submit"
          variant={canPasskey ? 'secondary' : 'primary'}
          busy={withPassword.isPending}
          disabled={!username || !password}
        >
          Sign in
        </Button>
      </form>
      <FormError message={error} />
      <div className="screen-footer">
        <p className="footnote center">
          Lost your phone or forgot your password?{' '}
          <button
            type="button"
            className="reveal"
            onClick={() => {
              resetAll();
              setRecovering(true);
            }}
          >
            Use a recovery code
          </button>
        </p>
        <p className="footnote center">New here? You’ll need an invite link from an admin.</p>
      </div>
    </main>
  );
}
