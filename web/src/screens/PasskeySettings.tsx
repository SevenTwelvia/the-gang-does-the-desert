import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { checkPasskeyName, type Me, type PasskeyInfo } from '@dg/shared/client';
import { KeyRound, Plus } from 'lucide-react';
import { addPasskey } from '../api/actions';
import { api } from '../api/client';
import { keys, setMe, usePasskeys } from '../api/queries';
import { Sheet } from '../components/Sheet';
import { Button, Field, FormError, NavBar, RowButton, Section, Spinner } from '../components/ui';
import { formatAgo, formatDate } from '../lib/format';
import { problemWith } from '../lib/hooks';
import { passkeysSupported } from '../lib/passkeys';
import { shownError, useMe, useNow, useRecentAuth, useToast } from '../session';

function describe(p: PasskeyInfo, now: number): string {
  const parts = [
    p.synced ? 'Synced to your other devices' : 'This device only',
    `added ${formatDate(p.createdAt, now)}`,
    p.lastUsedAt ? `last used ${formatAgo(p.lastUsedAt, now)}` : 'not used yet',
  ];
  if (!p.onThisAddress) parts.push(`works on ${p.host} only`);
  return parts.join(' · ');
}

function PasskeySheet({ passkey, onClose }: { passkey: PasskeyInfo; onClose: () => void }) {
  const client = useQueryClient();
  const me = useMe();
  const toast = useToast();
  const withRecentAuth = useRecentAuth();
  const [name, setName] = useState(passkey.name);
  const [problem, setProblem] = useState<string | null>(null);
  const rename = useMutation({
    mutationFn: () =>
      api.patch<{ passkeys: PasskeyInfo[] }>(`/api/me/passkeys/${encodeURIComponent(passkey.id)}`, {
        name,
      }),
    onSuccess: (r) => {
      client.setQueryData(keys.passkeys, r.passkeys);
      toast('Saved');
      onClose();
    },
  });
  const remove = useMutation({
    mutationFn: () =>
      withRecentAuth(() =>
        api.del<{ me: Me; passkeys: PasskeyInfo[] }>(
          `/api/me/passkeys/${encodeURIComponent(passkey.id)}`,
        ),
      ),
    onSuccess: (r) => {
      setMe(client, r.me);
      client.setQueryData(keys.passkeys, r.passkeys);
      toast('Passkey removed');
      onClose();
    },
  });
  const onlyWay = me.passkeyCount === 1 && !me.hasPassword;
  return (
    <Sheet open onClose={onClose} title="Passkey">
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          const issue = problemWith(checkPasskeyName(name));
          setProblem(issue);
          if (!issue) rename.mutate();
        }}
      >
        <Field
          label="Name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          hint="So you can tell your passkeys apart, like “Dustin’s iPhone”."
        />
        <Button type="submit" busy={rename.isPending}>
          Save name
        </Button>
      </form>
      <div className="stack-sm">
        <Button
          variant="danger"
          busy={remove.isPending}
          disabled={onlyWay}
          onClick={() => remove.mutate()}
        >
          Remove passkey
        </Button>
        {onlyWay ? (
          <p className="hint">
            This is your only way to sign in. Add a password or another passkey first.
          </p>
        ) : (
          <p className="hint">
            Also delete it from your phone’s passwords list, or it will keep offering it.
          </p>
        )}
      </div>
      <FormError message={problem ?? shownError(rename.error) ?? shownError(remove.error)} />
    </Sheet>
  );
}

export function PasskeySettings() {
  const client = useQueryClient();
  const now = useNow();
  const toast = useToast();
  const passkeys = usePasskeys();
  const withRecentAuth = useRecentAuth();
  const [open, setOpen] = useState<PasskeyInfo | null>(null);
  const add = useMutation({
    mutationFn: () => withRecentAuth(addPasskey, { gesture: true }),
    onSuccess: (r) => {
      setMe(client, r.me);
      client.setQueryData(keys.passkeys, r.passkeys);
      toast('Passkey added');
    },
  });

  return (
    <div className="page">
      <NavBar back={{ to: '/settings/account', label: 'Account' }} title="Passkeys" />
      <p className="lede">
        Sign in with Face ID, your fingerprint or your screen lock. Synced passkeys (iCloud
        Keychain, Google Password Manager) follow you to a new phone.
      </p>
      <Section title="Your passkeys">
        {passkeys.isPending ? (
          <Spinner />
        ) : passkeys.data?.length ? (
          <div className="list">
            {passkeys.data.map((p) => (
              <RowButton
                key={p.id}
                icon={<KeyRound size={18} aria-hidden="true" />}
                title={p.name}
                sub={describe(p, now)}
                onClick={() => setOpen(p)}
                chevron
              />
            ))}
          </div>
        ) : (
          <p className="card muted">No passkeys yet. Add one for one-tap sign-in on this device.</p>
        )}
      </Section>
      {passkeysSupported() ? (
        <Button
          icon={<Plus size={20} aria-hidden="true" />}
          busy={add.isPending}
          onClick={() => add.mutate()}
        >
          Add a passkey on this device
        </Button>
      ) : (
        <p className="callout muted">This browser can’t make passkeys.</p>
      )}
      <FormError message={shownError(add.error)} />
      {open ? <PasskeySheet passkey={open} onClose={() => setOpen(null)} /> : null}
    </div>
  );
}
