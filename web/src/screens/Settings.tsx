import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  PAY_APPS,
  PAY_APP_LABELS,
  checkFirstName,
  checkLastName,
  checkNickname,
  fullName,
  type Appearance,
  type AppNotification,
  type Me,
  type PayHandles,
} from '@dg/shared/client';
import {
  BellRing,
  CalendarPlus,
  DoorOpen,
  KeyRound,
  LogOut,
  Printer,
  Shield,
  ShieldAlert,
  SquarePlus,
  SunMoon,
  Tent,
  UserCog,
  Users,
  Wallet,
} from 'lucide-react';
import { signOut } from '../api/actions';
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
  Segmented,
  Spinner,
} from '../components/ui';
import { alertText, isAccountAlert } from '../lib/alerts';
import { plural } from '../lib/format';
import { problemWith } from '../lib/hooks';
import { clearMediaQueue } from '../lib/mediaQueue';
import { clearOutbox } from '../lib/outbox';
import { isStandalone, thisDevice } from '../lib/platform';
import { shownError, useMe, useNow, useRecentAuth, useToast } from '../session';
import { NotFound } from './NotFound';
import { usePushControls } from './pushControls';
import { AvatarPicker, NOTIFY_ROWS, PayHandlesFields, cleanHandles, roleLine } from './shared';

const APPEARANCE_OPTIONS = [
  { value: 'system', label: 'Match phone' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
] as const;

/** Saves appearance right away, showing the change before the server answers. */
function usePatchAppearance() {
  const client = useQueryClient();
  const me = useMe();
  return useMutation({
    mutationFn: (appearance: Appearance) => api.patch<{ me: Me }>('/api/me', { appearance }),
    onMutate: (appearance) => setMe(client, { ...me, appearance }),
    onSuccess: (r) => setMe(client, r.me),
    onError: () => setMe(client, me),
  });
}

function AppearanceSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const me = useMe();
  const patchAppearance = usePatchAppearance();
  return (
    <Sheet open={open} onClose={onClose} title="Appearance" closeLabel="Done">
      <div className="stack">
        <Segmented<Appearance>
          label="Appearance"
          value={me.appearance}
          options={APPEARANCE_OPTIONS}
          onChange={(a) => patchAppearance.mutate(a)}
        />
        <p className="footnote muted">Match phone follows your device’s light or dark setting.</p>
      </div>
    </Sheet>
  );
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
      <div className="stack">
        <AvatarPicker
          size={80}
          previewPerson={{
            firstName: firstName || me.firstName,
            lastName: lastName || me.lastName,
            color: me.color,
            avatarUrl: me.avatarUrl,
          }}
        />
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
            hint="People see your nickname first; your real name shows on your profile."
          />
          <FormError message={problem ?? shownError(save.error)} />
          <Button type="submit" busy={save.isPending}>
            Save
          </Button>
        </form>
      </div>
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

function AccountAlertsSheet({
  open,
  onClose,
  alerts,
  now,
}: {
  open: boolean;
  onClose: () => void;
  alerts: AppNotification[];
  now: number;
}) {
  return (
    <Sheet open={open} onClose={onClose} title="Account alerts" closeLabel="Done">
      <div className="list">
        {alerts.map((n) => {
          const { title, body } = alertText(n, now);
          return <Row key={n.id} title={title} sub={body} />;
        })}
      </div>
      <p className="footnote muted">Only you see alerts about your account.</p>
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

function signInSummaryFor(me: Me): string {
  if (me.passkeyCount && me.hasPassword) return 'Passkey + password';
  if (me.passkeyCount) return 'Passkey';
  return 'Password';
}

export function AccountSettings() {
  const me = useMe();
  const now = useNow();
  const accountAlerts = useAccountAlerts();
  const [alertsOpen, setAlertsOpen] = useState(false);

  const recentAlerts = (accountAlerts.data ?? []).filter(isAccountAlert).slice(0, 5);
  const latestAlert = recentAlerts[0] ? alertText(recentAlerts[0], now).title : '';

  return (
    <div className="page">
      <NavBar back={{ to: '/settings', label: 'Settings' }} title="Account" />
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
        {recentAlerts.length ? (
          <RowButton
            icon={<ShieldAlert size={18} aria-hidden="true" />}
            title="Account alerts"
            sub={`${plural(recentAlerts.length, 'recent alert')} · ${latestAlert}`}
            onClick={() => setAlertsOpen(true)}
            chevron
          />
        ) : null}
        {!isStandalone() ? (
          <RowLink
            to="/settings/install"
            icon={<SquarePlus size={18} aria-hidden="true" />}
            title="Add to Home Screen"
            sub="Opens full screen, like a regular app"
          />
        ) : null}
      </div>
      {alertsOpen ? (
        <AccountAlertsSheet
          open
          onClose={() => setAlertsOpen(false)}
          alerts={recentAlerts}
          now={now}
        />
      ) : null}
    </div>
  );
}

export function TripSettings() {
  const me = useMe();
  const home = useHome();
  if (!home.data) {
    return (
      <div className="page">
        <NavBar back={{ to: '/settings', label: 'Settings' }} title="Trips" />
        <Spinner />
      </div>
    );
  }
  const editable = home.data.current?.canEdit ? home.data.current : null;
  const upcoming = me.isAdmin ? (home.data.upcoming ?? []) : [];
  if (!home.data.canCreateTrip && !editable && !upcoming.length) return <NotFound />;

  return (
    <div className="page">
      <NavBar back={{ to: '/settings', label: 'Settings' }} title="Trips" />
      <div className="list">
        {home.data.canCreateTrip ? (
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
            sub="Current trip · details, cover"
          />
        ) : null}
        {upcoming.map((t) => (
          <RowLink
            key={t.id}
            to={`/trips/${t.id}/setup`}
            icon={<Tent size={18} aria-hidden="true" />}
            title={`Edit ${t.name}`}
            sub={`Upcoming · ${t.startDate.slice(0, 4)} · details, cover`}
          />
        ))}
      </div>
    </div>
  );
}

export function AdminSettings() {
  const me = useMe();
  if (!me.isAdmin) return <NotFound />;

  return (
    <div className="page">
      <NavBar back={{ to: '/settings', label: 'Settings' }} title="Admin" />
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
    </div>
  );
}

export function Settings() {
  const me = useMe();
  const client = useQueryClient();
  const boot = useBootstrap().data;
  const push = usePushControls();
  const accountAlerts = useAccountAlerts();
  const home = useHome();
  const editable = home.data?.current?.canEdit ? home.data.current : null;
  const upcoming = me.isAdmin ? (home.data?.upcoming ?? []) : [];
  const hasTrips = Boolean(home.data?.canCreateTrip || editable || upcoming.length);
  const [sheet, setSheet] = useState<'profile' | 'handles' | 'appearance' | 'leave' | null>(null);
  const out = useMutation({ mutationFn: () => signOut(client) });

  const handles = PAY_APPS.filter((app) => me.payHandles[app]);
  const device = thisDevice();
  const enabledCount = NOTIFY_ROWS.filter(({ category }) => me.notify[category]).length;
  const pushSummary =
    push.state === 'on'
      ? `On for ${device}`
      : push.state === 'off'
        ? `Off for ${device}`
        : push.state === 'needs-install'
          ? 'Add to Home Screen first'
          : push.state === 'blocked'
            ? 'Blocked on this device'
            : 'In-app alerts only';
  const appearanceLabel =
    APPEARANCE_OPTIONS.find((o) => o.value === me.appearance)?.label ?? 'Match phone';
  const signInSummary = signInSummaryFor(me);
  const recentAlerts = (accountAlerts.data ?? []).filter(isAccountAlert).slice(0, 5);
  const accountSub = recentAlerts.length
    ? `${signInSummary} · ${plural(recentAlerts.length, 'recent alert')}`
    : `${signInSummary} · passkeys, password`;
  const tripsSub =
    editable && home.data?.canCreateTrip
      ? `Plan a trip or edit ${editable.name}`
      : editable
        ? `Edit ${editable.name}`
        : upcoming.length
          ? 'Plan a trip or edit upcoming trips'
          : 'Plan a new trip';
  const closeSheet = () => setSheet(null);

  return (
    <div className="page">
      <NavBar back={{ to: '/', label: 'Home' }} title="Settings" />

      <div className="card profile-card">
        <button
          type="button"
          className="profile-avatar-btn"
          aria-label="Change profile photo"
          onClick={() => setSheet('profile')}
        >
          <Avatar person={me} size={56} />
        </button>
        <div className="row-main">
          <span className="title">{me.nickname}</span>
          <span className="row-sub">{fullName(me)}</span>
          <span className="row-sub">{roleLine(me)}</span>
        </div>
        <Button small variant="secondary" onClick={() => setSheet('profile')}>
          Edit
        </Button>
      </div>

      <div className="list">
        <RowButton
          icon={<Wallet size={18} aria-hidden="true" />}
          title="Payment handles"
          sub={
            handles.length
              ? handles.map((a) => PAY_APP_LABELS[a]).join(', ')
              : 'Add Venmo, Cash App, PayPal, Zelle or Apple Cash'
          }
          onClick={() => setSheet('handles')}
          chevron
        />
        <RowLink
          to="/settings/notifications"
          icon={<BellRing size={18} aria-hidden="true" />}
          title="Notifications"
          sub={`${pushSummary} · ${enabledCount} of ${NOTIFY_ROWS.length} alerts`}
        />
        <RowButton
          icon={<SunMoon size={18} aria-hidden="true" />}
          title="Appearance"
          sub={appearanceLabel}
          onClick={() => setSheet('appearance')}
          chevron
        />
        <RowLink
          to="/settings/account"
          icon={<UserCog size={18} aria-hidden="true" />}
          title="Account"
          sub={accountSub}
        />
        {hasTrips ? (
          <RowLink
            to="/settings/trips"
            icon={<Tent size={18} aria-hidden="true" />}
            title="Trips"
            sub={tripsSub}
          />
        ) : null}
        {me.isAdmin ? (
          <RowLink
            to="/settings/admin"
            icon={<Shield size={18} aria-hidden="true" />}
            title="Admin"
            sub={me.isOwner ? 'Members, invites, recovery sheet' : 'Members, invites, security'}
          />
        ) : null}
      </div>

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
      {sheet === 'appearance' ? <AppearanceSheet open onClose={closeSheet} /> : null}
      {sheet === 'leave' ? <LeaveSheet open onClose={closeSheet} /> : null}
    </div>
  );
}
