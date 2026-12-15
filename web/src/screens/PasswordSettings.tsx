import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { PASSWORD_MIN, checkPassword, checkUsername, type Me } from '@dg/shared/client';
import { api } from '../api/client';
import { setMe } from '../api/queries';
import { Sheet } from '../components/Sheet';
import { Button, Field, FormError, NavBar, PasswordField, Row, Section } from '../components/ui';
import { problemWith } from '../lib/hooks';
import { shownError, useMe, useRecentAuth, useToast } from '../session';

function UsernameSheet({ onClose }: { onClose: () => void }) {
  const me = useMe();
  const client = useQueryClient();
  const toast = useToast();
  const withRecentAuth = useRecentAuth();
  const [username, setUsername] = useState(me.username);
  const [problem, setProblem] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () => withRecentAuth(() => api.put<{ me: Me }>('/api/me/username', { username })),
    onSuccess: (r) => {
      setMe(client, r.me);
      toast('Username changed');
      onClose();
    },
  });
  return (
    <Sheet open onClose={onClose} title="Username">
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          const issue = problemWith(checkUsername(username));
          setProblem(issue);
          if (!issue) save.mutate();
        }}
      >
        <Field
          label="New username"
          value={username}
          onChange={(e) => setUsername(e.target.value.toLowerCase())}
          autoComplete="username"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          hint="Only for signing in with a password. Nobody else sees it except admins."
        />
        <FormError message={problem ?? shownError(save.error)} />
        <Button type="submit" busy={save.isPending}>
          Save
        </Button>
      </form>
    </Sheet>
  );
}

function PasswordSheet({ onClose }: { onClose: () => void }) {
  const me = useMe();
  const client = useQueryClient();
  const toast = useToast();
  const withRecentAuth = useRecentAuth();
  const [password, setPassword] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () => withRecentAuth(() => api.put<{ me: Me }>('/api/me/password', { password })),
    onSuccess: (r) => {
      setMe(client, r.me);
      toast(me.hasPassword ? 'Password changed' : 'Password added');
      onClose();
    },
  });
  return (
    <Sheet open onClose={onClose} title={me.hasPassword ? 'Change password' : 'Add a password'}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          const issue = problemWith(checkPassword(password));
          setProblem(issue);
          if (!issue) save.mutate();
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
          hint={`At least ${PASSWORD_MIN} characters. Pick one you don’t use anywhere else; common ones are blocked.`}
        />
        <FormError message={problem ?? shownError(save.error)} />
        <Button type="submit" busy={save.isPending}>
          Save password
        </Button>
      </form>
    </Sheet>
  );
}

export function PasswordSettings() {
  const me = useMe();
  const client = useQueryClient();
  const toast = useToast();
  const withRecentAuth = useRecentAuth();
  const [sheet, setSheet] = useState<'username' | 'password' | null>(null);
  const remove = useMutation({
    mutationFn: () => withRecentAuth(() => api.del<{ me: Me }>('/api/me/password')),
    onSuccess: (r) => {
      setMe(client, r.me);
      toast('Password removed');
    },
  });

  return (
    <div className="page">
      <NavBar back={{ to: '/settings/account', label: 'Account' }} title="Username & password" />
      <Section title="Username" foot="Only you and the admins see your username.">
        <div className="list">
          <Row
            title={me.username}
            trailing={
              <Button small variant="secondary" onClick={() => setSheet('username')}>
                Change
              </Button>
            }
          />
        </div>
      </Section>
      <Section
        title="Password"
        foot="A backup for phones that can’t use passkeys. Signing in with it on a new device sends you an alert."
      >
        <div className="list">
          <Row
            title={me.hasPassword ? 'Password is set' : 'No password'}
            trailing={
              <Button small variant="secondary" onClick={() => setSheet('password')}>
                {me.hasPassword ? 'Change' : 'Add'}
              </Button>
            }
          />
        </div>
        {me.hasPassword && me.passkeyCount > 0 ? (
          <Button variant="plain" busy={remove.isPending} onClick={() => remove.mutate()}>
            Remove password (use passkeys only)
          </Button>
        ) : null}
        <FormError message={shownError(remove.error)} />
      </Section>
      {sheet === 'username' ? <UsernameSheet onClose={() => setSheet(null)} /> : null}
      {sheet === 'password' ? <PasswordSheet onClose={() => setSheet(null)} /> : null}
    </div>
  );
}
