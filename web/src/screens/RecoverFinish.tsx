import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { PASSWORD_MIN, checkPassword, type Me } from '@dg/shared/client';
import { KeyRound } from 'lucide-react';
import { addPasskey } from '../api/actions';
import { api } from '../api/client';
import { keys, setMe } from '../api/queries';
import { AppIcon } from '../components/art';
import { Button, FormError, PasswordField } from '../components/ui';
import { problemWith } from '../lib/hooks';
import { passkeysSupported } from '../lib/passkeys';
import { shownError, useMe } from '../session';

/** After a recovery code: make a new passkey or password before anything else. */
export function RecoverFinish() {
  const me = useMe();
  const client = useQueryClient();
  const canPasskey = passkeysSupported();
  const [passwordOpen, setPasswordOpen] = useState(!canPasskey);
  const [password, setPassword] = useState('');
  const [problem, setProblem] = useState<string | null>(null);

  const passkey = useMutation({
    mutationFn: addPasskey,
    onSuccess: (r) => {
      client.setQueryData(keys.passkeys, r.passkeys);
      setMe(client, r.me);
    },
  });
  const withPassword = useMutation({
    mutationFn: () => api.put<{ me: Me }>('/api/me/password', { password }),
    onSuccess: (r) => setMe(client, r.me),
  });
  const error = problem ?? shownError(passkey.error) ?? shownError(withPassword.error);

  return (
    <main className="screen">
      <div className="screen-hero">
        <AppIcon size={72} />
        <h1 className="h1">You’re back in, {me.nickname}</h1>
        <p className="lede">
          Make a new passkey or password now, so next time you can sign in without a code.
        </p>
      </div>
      {canPasskey ? (
        <div className="card stack">
          <div className="cluster">
            <span className="row-icon">
              <KeyRound size={18} aria-hidden="true" />
            </span>
            <div className="row-main">
              <span className="row-title">
                <strong>Sign in with a passkey</strong>
              </span>
              <span className="row-sub">Face ID or your fingerprint. Nothing to remember.</span>
            </div>
          </div>
          <Button
            busy={passkey.isPending}
            onClick={() => {
              setProblem(null);
              withPassword.reset();
              passkey.mutate();
            }}
          >
            Create a passkey
          </Button>
        </div>
      ) : null}
      {canPasskey && !passwordOpen ? (
        <Button variant="plain" onClick={() => setPasswordOpen(true)}>
          Use a password instead
        </Button>
      ) : null}
      {passwordOpen ? (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            passkey.reset();
            const issue = problemWith(checkPassword(password));
            setProblem(issue);
            if (!issue) withPassword.mutate();
          }}
        >
          <input
            type="text"
            name="username"
            autoComplete="username"
            value={me.username}
            readOnly
            hidden
          />
          <PasswordField
            label={`New password for ${me.username}`}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="new-password"
            minLength={PASSWORD_MIN}
            hint={`At least ${PASSWORD_MIN} characters, and not one you use anywhere else.`}
          />
          <Button
            type="submit"
            variant={canPasskey ? 'secondary' : 'primary'}
            busy={withPassword.isPending}
          >
            Save password
          </Button>
        </form>
      ) : null}
      <FormError message={error} />
      <p className="footnote">Your other phones and computers were signed out, to be safe.</p>
    </main>
  );
}
