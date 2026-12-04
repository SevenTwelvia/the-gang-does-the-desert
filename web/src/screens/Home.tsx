import { useState } from 'react';
import { Link } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { APP_NAME, type AppNotification } from '@dg/shared/client';
import { BellRing, ShieldCheck, SquarePlus, UserPlus, X } from 'lucide-react';
import { api } from '../api/client';
import { keys, useNotifications, usePeople } from '../api/queries';
import { Avatar, CoverArt } from '../components/art';
import { Banner, Button, ButtonLink, RowLink, Section, Spinner } from '../components/ui';
import { formatDateTime } from '../lib/format';
import { isIOS, isPhoneOrTablet, isStandalone } from '../lib/platform';
import { useMe, useNow } from '../session';
import { usePushControls } from './pushControls';
import { roleLine } from './shared';

const INSTALL_DISMISSED = 'dg-install-dismissed';

function readDismissed(): boolean {
  try {
    return localStorage.getItem(INSTALL_DISMISSED) === '1';
  } catch {
    return false;
  }
}

/** Account alerts in words (the same ones arrive as notifications). */
export function alertText(n: AppNotification, now: number): { title: string; body: string } {
  const at = typeof n.data.at === 'number' ? formatDateTime(n.data.at, now) : '';
  switch (n.type) {
    case 'new_device':
      return {
        title: 'New sign-in to your account',
        body: `${String(n.data.device ?? 'A new device')}${at ? `, ${at}` : ''}. Not you? Ask an admin for help.`,
      };
    case 'recovery_used':
      return {
        title: 'Recovery code used',
        body: `Your account was opened with a recovery code${at ? ` (${at})` : ''}. Other devices were signed out. If a phone was lost, remove its passkey: You & settings, then Passkeys.`,
      };
    default:
      return {
        title: 'Recovery code made for your account',
        body: `${String(n.data.by ?? 'An admin')} made a one-time recovery code for your account. Not expecting it? Tell an admin.`,
      };
  }
}

function AlertCard({ n, now, onDone }: { n: AppNotification; now: number; onDone: () => void }) {
  const { title, body } = alertText(n, now);
  return (
    <Banner
      tone="warning"
      title={title}
      action={
        <button type="button" className="icon-button" onClick={onDone} aria-label="Got it">
          <X size={20} aria-hidden="true" />
        </button>
      }
    >
      {body}
    </Banner>
  );
}

export function Home() {
  const me = useMe();
  const client = useQueryClient();
  const now = useNow();
  const people = usePeople();
  const notes = useNotifications();
  const push = usePushControls();
  const [installDismissed, setInstallDismissed] = useState(readDismissed);
  const markRead = useMutation({
    mutationFn: (ids: string[]) =>
      api.post<{ notifications: AppNotification[] }>('/api/notifications/read', { ids }),
    onSuccess: (r) => client.setQueryData(keys.notifications, r.notifications),
  });

  const unread = (notes.data ?? []).filter((n) => !n.readAt);
  const gang = (people.data ?? []).filter((p) => p.status === 'active');
  const showInstall = isPhoneOrTablet() && !isStandalone() && !installDismissed;
  const showPush = !showInstall && push.state === 'off';

  return (
    <>
      <header className="cover">
        <CoverArt />
        <div className="cover-bar">
          <span className="cover-name">{APP_NAME}</span>
          <Link to="/settings" className="cover-me" aria-label="You and settings">
            <Avatar person={me} size={40} />
          </Link>
        </div>
        <div className="cover-text">
          <h1 className="title">Hi, {me.nickname}</h1>
          <p className="callout">Trip plans, the countdown and weather land here soon.</p>
        </div>
      </header>
      <div className="page page-after-cover">
        {unread.map((n) => (
          <AlertCard key={n.id} n={n} now={now} onDone={() => markRead.mutate([n.id])} />
        ))}

        {showInstall ? (
          <div className="card install-card">
            <SquarePlus size={22} aria-hidden="true" className="accent" />
            <Link to="/settings/install" className="row-main install-link">
              <span className="row-title">
                <strong>Add to Home Screen</strong>
              </span>
              <span className="row-sub">
                {isIOS()
                  ? 'Get notifications on this iPhone'
                  : 'Opens full screen, like a regular app'}
              </span>
            </Link>
            <button
              type="button"
              className="icon-button"
              aria-label="Hide this reminder"
              onClick={() => {
                try {
                  localStorage.setItem(INSTALL_DISMISSED, '1');
                } catch {
                  // Fine: it just shows again next time.
                }
                setInstallDismissed(true);
              }}
            >
              <X size={20} aria-hidden="true" />
            </button>
          </div>
        ) : null}

        {showPush ? (
          <div className="card stack-sm">
            <div className="cluster">
              <BellRing size={20} aria-hidden="true" className="accent" />
              <strong>Turn on notifications?</strong>
            </div>
            <p className="callout muted">
              So you hear about new sign-ins now, and chat and money later.
            </p>
            <Button small variant="secondary" busy={push.busy} onClick={push.turnOn}>
              Turn on
            </Button>
            {push.error ? (
              <p className="field-error" role="alert">
                {push.error}
              </p>
            ) : null}
          </div>
        ) : null}

        <Section
          title="The gang"
          aside={gang.length ? <span className="footnote">{gang.length} so far</span> : null}
          foot="Tap someone to see their profile or give them a new nickname."
        >
          {people.isPending ? (
            <Spinner label="Loading the gang" />
          ) : (
            <div className="list">
              {gang.map((p) => (
                <RowLink
                  key={p.id}
                  to={`/people/${p.id}`}
                  leading={<Avatar person={p} size={40} />}
                  title={p.id === me.id ? `${p.nickname} (you)` : p.nickname}
                  sub={roleLine(p)}
                />
              ))}
            </div>
          )}
        </Section>

        {me.isAdmin ? (
          <ButtonLink
            to="/admin/members"
            variant="secondary"
            icon={<UserPlus size={20} aria-hidden="true" />}
          >
            Invite someone
          </ButtonLink>
        ) : null}

        <p className="footnote center home-note">
          <ShieldCheck size={14} aria-hidden="true" className="inline-icon" /> Private to the gang.
          Nothing here is shared outside the group.
        </p>
      </div>
    </>
  );
}
