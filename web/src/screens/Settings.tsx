import { Suspense, lazy, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  PAY_APPS,
  PAY_APP_LABELS,
  checkFirstName,
  checkLastName,
  checkNickname,
  fullName,
  type Appearance,
  type LockScreenPreview,
  type Me,
  type NotifyCategory,
  type PayHandles,
} from '@dg/shared/client';
import {
  BellOff,
  BellRing,
  CalendarPlus,
  DoorOpen,
  KeyRound,
  LogOut,
  Printer,
  SquarePlus,
  Tent,
  UserCog,
  Users,
} from 'lucide-react';
import { signOut } from '../api/actions';
import { useChatState } from '../api/chat';
import { api } from '../api/client';
import { keys, setMe, signedOut, useAccountAlerts, useBootstrap, useHome } from '../api/queries';
import { Avatar } from '../components/art';
import { Sheet } from '../components/Sheet';
import {
  Banner,
  Button,
  Field,
  FormError,
  NavBar,
  Row,
  RowButton,
  RowLink,
  Section,
  Segmented,
  SwitchRow,
} from '../components/ui';
import { problemWith } from '../lib/hooks';
import { alertText, isAccountAlert } from '../lib/alerts';
import { clearMediaQueue } from '../lib/mediaQueue';
import { clearOutbox } from '../lib/outbox';
import { isStandalone, thisDevice } from '../lib/platform';
import { shownError, useMe, useNow, useRecentAuth, useToast } from '../session';
import { muteRowText } from './chat/mute';
import { PushTestButton, usePushControls } from './pushControls';
import {
  LockScreenSample,
  NOTIFY_ROWS,
  PREVIEW_OPTIONS,
  PayHandlesFields,
  cleanHandles,
  roleLine,
} from './shared';

// The chat's mute sheet comes with the chat screens' code, when first opened.
const MuteSheet = lazy(() => import('./chat/MuteSheet').then((m) => ({ default: m.MuteSheet })));

const APPEARANCE_OPTIONS = [
  { value: 'system', label: 'Match phone' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
] as const;

/** Saves part of "me" right away, showing the change before the server answers. */
function usePatchMe() {
  const client = useQueryClient();
  const me = useMe();
  return useMutation({
    mutationFn: (
      patch: Partial<Pick<Me, 'appearance' | 'lockScreenPreview'>> & {
        notify?: Partial<Me['notify']>;
      },
    ) => api.patch<{ me: Me }>('/api/me', patch),
    onMutate: (patch) =>
      setMe(client, { ...me, ...patch, notify: { ...me.notify, ...patch.notify } } as Me),
    onSuccess: (r) => setMe(client, r.me),
    onError: () => setMe(client, me),
  });
}

function EditProfileSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const me = useMe();
  const client = useQueryClient();
  const toast = useToast();
  const [firstName, setFirstName] = useState(me.firstName);
  const [lastName, setLastName] = useState(me.lastName);
  const [nickname, setNickname] = useState(me.nickname);
  const [problem, setProblem] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: async () => {
      const renamed = nickname.trim() !== me.nickname;
      if (renamed) {
        await api.put(`/api/people/${encodeURIComponent(me.id)}/nickname`, { nickname });
      }
      return { renamed, ...(await api.patch<{ me: Me }>('/api/me', { firstName, lastName })) };
    },
    onSuccess: (r) => {
      if (r.renamed) toast(`${me.nickname} is now ${r.me.nickname}. Posted in chat.`);
      setMe(client, r.me);
      void client.invalidateQueries({ queryKey: keys.people });
      onClose();
    },
  });
  return (
    <Sheet open={open} onClose={onClose} title="Edit profile">
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          const issue =
            problemWith(checkNickname(nickname)) ??
            problemWith(checkFirstName(firstName)) ??
            problemWith(checkLastName(lastName));
          setProblem(issue);
          if (!issue) save.mutate();
        }}
      >
        <Field label="Nickname" value={nickname} onChange={(e) => setNickname(e.target.value)} />
        <Field
          label="First name"
          value={firstName}
          onChange={(e) => setFirstName(e.target.value)}
          autoComplete="given-name"
        />
        <Field
          label="Last name"
          value={lastName}
          onChange={(e) => setLastName(e.target.value)}
          autoComplete="family-name"
          hint="People see your nickname first and tap it for your real name."
        />
        <FormError message={problem ?? shownError(save.error)} />
        <Button type="submit" busy={save.isPending}>
          Save
        </Button>
      </form>
    </Sheet>
  );
}

function HandlesSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const me = useMe();
  const client = useQueryClient();
  const [handles, setHandles] = useState<PayHandles>(me.payHandles);
  const save = useMutation({
    mutationFn: () => api.patch<{ me: Me }>('/api/me', { payHandles: cleanHandles(handles) }),
    onSuccess: (r) => {
      setMe(client, r.me);
      onClose();
    },
  });
  return (
    <Sheet open={open} onClose={onClose} title="Payment handles">
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <p className="footnote">All optional. People paying you see these on the Pay screen.</p>
        <PayHandlesFields value={handles} onChange={setHandles} />
        <FormError message={shownError(save.error)} />
        <Button type="submit" busy={save.isPending}>
          Save
        </Button>
      </form>
    </Sheet>
  );
}

function LeaveSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const client = useQueryClient();
  const withRecentAuth = useRecentAuth();
  const leave = useMutation({
    mutationFn: () => withRecentAuth(() => api.post('/api/me/leave')),
    onSuccess: () => {
      // Messages and uploads still waiting go too: they'd be sent as nobody.
      clearOutbox();
      clearMediaQueue();
      signedOut(client);
    },
  });
  return (
    <Sheet open={open} onClose={onClose} title="Leave the group">
      <p>
        Your posts and photos stay; your access ends and you’re signed out everywhere. An admin can
        let you back in later.
      </p>
      <FormError message={shownError(leave.error)} />
      <Button variant="danger" busy={leave.isPending} onClick={() => leave.mutate()}>
        Leave the group
      </Button>
    </Sheet>
  );
}

export function Settings() {
  const me = useMe();
  const client = useQueryClient();
  const boot = useBootstrap().data;
  const now = useNow();
  const patch = usePatchMe();
  const push = usePushControls();
  const accountAlerts = useAccountAlerts();
  const home = useHome();
  const editable = home.data?.current?.canEdit ? home.data.current : null;
  const chatState = useChatState();
  const [muteOpen, setMuteOpen] = useState(false);
  const [sheet, setSheet] = useState<'profile' | 'handles' | 'leave' | null>(null);
  const out = useMutation({ mutationFn: () => signOut(client) });

  const handles = PAY_APPS.filter((app) => me.payHandles[app]);
  const missing = PAY_APPS.filter((app) => !me.payHandles[app]).map((app) => PAY_APP_LABELS[app]);
  const device = thisDevice();
  const signInSummary =
    me.passkeyCount && me.hasPassword
      ? 'Passkey + password'
      : me.passkeyCount
        ? 'Passkey'
        : 'Password';
  const recentAlerts = (accountAlerts.data ?? []).filter(isAccountAlert).slice(0, 5);
  const closeSheet = () => setSheet(null);

  return (
    <div className="page">
      <NavBar back={{ to: '/', label: 'Home' }} title="You & settings" />

      <div className="card profile-card">
        <Avatar person={me} size={56} />
        <div className="row-main">
          <span className="title">{me.nickname}</span>
          <span className="row-sub">{fullName(me)}</span>
          <span className="row-sub">{roleLine(me)}</span>
        </div>
        <Button small variant="secondary" onClick={() => setSheet('profile')}>
          Edit
        </Button>
      </div>

      <Section
        title="Payment handles"
        aside={<span className="footnote">{handles.map((a) => PAY_APP_LABELS[a]).join(', ')}</span>}
        foot="People paying you see these on the Pay screen."
      >
        <div className="list">
          {handles.map((app) => (
            <RowButton
              key={app}
              title={PAY_APP_LABELS[app]}
              value={me.payHandles[app]}
              onClick={() => setSheet('handles')}
              chevron
            />
          ))}
          {missing.length ? (
            <RowButton
              title={handles.length ? `Add ${listOr(missing)}` : 'Add a payment handle'}
              sub={handles.length ? undefined : 'Venmo, Cash App, PayPal, Zelle, Apple Cash'}
              onClick={() => setSheet('handles')}
              chevron
            />
          ) : null}
        </div>
      </Section>

      <Section title="Notifications">
        <div className="list">
          {push.state === 'on' || push.state === 'off' ? (
            <SwitchRow
              icon={<BellRing size={18} aria-hidden="true" />}
              title={`On for ${device}`}
              sub={push.state === 'on' ? 'Alerts pop up here' : 'Off: alerts show inside the app'}
              checked={push.state === 'on'}
              disabled={push.busy || push.loading}
              onChange={(on) => (on ? push.turnOn() : push.turnOff())}
            />
          ) : push.state === 'needs-install' ? (
            <RowLink
              to="/settings/install"
              icon={<BellRing size={18} aria-hidden="true" />}
              title="Add to Home Screen first"
              sub="On iPhone, notifications need the Home Screen app"
            />
          ) : (
            <Row
              icon={<BellRing size={18} aria-hidden="true" />}
              title={push.state === 'blocked' ? 'Blocked on this device' : 'Not available here'}
              sub={
                push.state === 'blocked'
                  ? 'Allow notifications for this app in your phone or browser settings'
                  : 'This browser can’t show notifications; alerts show in the app'
              }
            />
          )}
          {NOTIFY_ROWS.map(({ category, title, sub, icon: Icon }) => (
            <SwitchRow
              key={category}
              icon={<Icon size={18} aria-hidden="true" />}
              title={title}
              sub={sub}
              checked={me.notify[category]}
              onChange={(on) =>
                patch.mutate({ notify: { [category]: on } as Record<NotifyCategory, boolean> })
              }
            />
          ))}
        </div>
        {chatState.data ? (
          <div className="list">
            <RowButton
              icon={<BellOff size={18} aria-hidden="true" />}
              title="Chat mute"
              value={muteRowText(chatState.data.mute, now)}
              onClick={() => setMuteOpen(true)}
              chevron
            />
          </div>
        ) : null}
        <p className="section-foot">New-sign-in alerts always come through.</p>
        {push.error ? <FormError message={push.error} /> : null}
      </Section>

      <Section title="Lock-screen previews" foot="Encrypted, so Apple and Google can’t read them.">
        <div className="card stack">
          <LockScreenSample preview={me.lockScreenPreview} />
          <Segmented<LockScreenPreview>
            label="Lock-screen previews"
            value={me.lockScreenPreview}
            options={PREVIEW_OPTIONS}
            onChange={(p) => patch.mutate({ lockScreenPreview: p })}
          />
          {push.state === 'on' ? <PushTestButton controls={push} /> : null}
        </div>
      </Section>

      <Section title="Appearance">
        <Segmented<Appearance>
          label="Appearance"
          value={me.appearance}
          options={APPEARANCE_OPTIONS}
          onChange={(a) => patch.mutate({ appearance: a })}
        />
      </Section>

      <Section title="Sign-in" aside={<span className="footnote">{signInSummary}</span>}>
        <div className="list">
          <RowLink
            to="/settings/passkeys"
            icon={<KeyRound size={18} aria-hidden="true" />}
            title="Passkeys"
            sub={
              me.passkeyCount
                ? `${me.passkeyCount} saved · Face ID, fingerprint or screen lock`
                : 'None yet · add one for one-tap sign-in'
            }
          />
          <RowLink
            to="/settings/password"
            icon={<UserCog size={18} aria-hidden="true" />}
            title="Username & password"
            sub={`${me.username}${me.hasPassword ? '' : ' · no password'}`}
          />
          {!isStandalone() ? (
            <RowLink
              to="/settings/install"
              icon={<SquarePlus size={18} aria-hidden="true" />}
              title="Add to Home Screen"
              sub="Opens full screen, like a regular app"
            />
          ) : null}
        </div>
      </Section>

      {recentAlerts.length ? (
        <Section title="Account alerts" foot="Only you see alerts about your account.">
          <div className="list">
            {recentAlerts.map((n) => {
              const { title, body } = alertText(n, now);
              return <Row key={n.id} title={title} sub={body} />;
            })}
          </div>
        </Section>
      ) : null}

      {home.data?.canCreateTrip || editable ? (
        <Section title="Trips">
          <div className="list">
            {home.data?.canCreateTrip ? (
              <RowLink
                to="/trips/new"
                icon={<CalendarPlus size={18} aria-hidden="true" />}
                title="Plan a new trip"
                sub="Add another upcoming trip to the calendar"
              />
            ) : null}
            {editable ? (
              <RowLink
                to={`/trips/${editable.id}/setup`}
                icon={<Tent size={18} aria-hidden="true" />}
                title={`Edit ${editable.name}`}
                sub="Current trip · details, organizers, cover, guests"
              />
            ) : null}
            {me.isAdmin
              ? (home.data?.upcoming ?? []).map((t) => (
                  <RowLink
                    key={t.id}
                    to={`/trips/${t.id}/setup`}
                    icon={<Tent size={18} aria-hidden="true" />}
                    title={`Edit ${t.name}`}
                    sub={`Upcoming · ${t.startDate.slice(0, 4)} · details, organizers, cover, guests`}
                  />
                ))
              : null}
          </div>
        </Section>
      ) : null}

      {me.isAdmin ? (
        <Section title="Admin">
          <div className="list">
            <RowLink
              to="/admin/members"
              icon={<Users size={18} aria-hidden="true" />}
              title="Members & invites"
              sub="Invite people, admins, recovery codes, security"
            />
            {me.isOwner ? (
              <RowLink
                to="/settings/recovery-sheet"
                icon={<Printer size={18} aria-hidden="true" />}
                title="Recovery sheet"
                sub="Print the master key for safekeeping"
              />
            ) : null}
          </div>
        </Section>
      ) : null}

      <div className="list">
        <RowButton
          icon={<LogOut size={18} aria-hidden="true" />}
          title="Sign out"
          sub={`Otherwise ${device} stays signed in about a year`}
          onClick={() => out.mutate()}
          disabled={out.isPending}
        />
        {!me.isOwner ? (
          <RowButton
            danger
            icon={<DoorOpen size={18} aria-hidden="true" />}
            title="Leave the group"
            sub="Your posts and photos stay; your access ends"
            onClick={() => setSheet('leave')}
          />
        ) : null}
      </div>
      <FormError message={shownError(out.error)} />
      {boot && !boot.secureContext ? (
        <Banner tone="warning" title="This address isn’t secure">
          Passkeys and notifications need the app’s https:// address.
        </Banner>
      ) : null}
      <p className="caption center">Version {boot?.version ?? ''}</p>

      {sheet === 'profile' ? <EditProfileSheet open onClose={closeSheet} /> : null}
      {sheet === 'handles' ? <HandlesSheet open onClose={closeSheet} /> : null}
      {sheet === 'leave' ? <LeaveSheet open onClose={closeSheet} /> : null}
      {muteOpen ? (
        <Suspense fallback={null}>
          <MuteSheet open onClose={() => setMuteOpen(false)} />
        </Suspense>
      ) : null}
    </div>
  );
}

function listOr(names: string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`;
}
