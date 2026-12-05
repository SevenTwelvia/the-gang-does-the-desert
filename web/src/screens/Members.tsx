import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import QRCode from 'qrcode';
import {
  fullName,
  type AdminMember,
  type BlockedAddress,
  type CreatedInvite,
  type InviteSummary,
  type IssuedRecoveryCode,
  type Person,
} from '@dg/shared/client';
import {
  Copy,
  KeyRound,
  Link2,
  Share,
  ShieldBan,
  ShieldCheck,
  Timer,
  UserPlus,
} from 'lucide-react';
import { api } from '../api/client';
import { keys, useHome, useInvites, useMembers, useSecurity, useTrips } from '../api/queries';
import { Avatar } from '../components/art';
import { Sheet } from '../components/Sheet';
import {
  Button,
  FormError,
  NavBar,
  Row,
  RowButton,
  Section,
  Segmented,
  Spinner,
} from '../components/ui';
import { formatAgo, formatDate, formatDateTime, formatIn, listNames, plural } from '../lib/format';
import { shownError, useMe, useNow, useRecentAuth, useToast } from '../session';
import { NotFound } from './NotFound';
import { memberChatLine } from './guestWindow';
import { roleLine } from './shared';

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function Qr({ text }: { text: string }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void QRCode.toDataURL(text, { margin: 1, width: 416, errorCorrectionLevel: 'M' }).then(
      (url) => live && setSrc(url),
    );
    return () => {
      live = false;
    };
  }, [text]);
  return src ? (
    <img className="qr" src={src} alt="QR code for the invite link" width={208} height={208} />
  ) : (
    <div className="qr" aria-hidden="true" />
  );
}

function InviteCard() {
  const client = useQueryClient();
  const toast = useToast();
  const now = useNow();
  const trips = useTrips();
  const [created, setCreated] = useState<CreatedInvite | null>(null);
  const [kind, setKind] = useState<'member' | 'guest'>('member');
  const upcoming = (trips.data ?? []).filter((t) => t.status === 'upcoming');
  const [tripId, setTripId] = useState('');
  const pickedTrip = upcoming.find((t) => t.id === tripId) ?? upcoming[0] ?? null;
  const create = useMutation({
    mutationFn: () =>
      api.post<CreatedInvite>(
        '/api/admin/invites',
        kind === 'guest' ? { kind, tripId: pickedTrip?.id } : { kind },
      ),
    onSuccess: (r) => {
      setCreated(r);
      void client.invalidateQueries({ queryKey: keys.invites });
    },
  });
  const canShare = typeof navigator.share === 'function';

  if (!created) {
    return (
      <div className="card stack">
        <p>Make a single-use link, with a QR code, for one person. It expires in 7 days.</p>
        <Segmented
          label="Who is this invite for?"
          value={kind}
          options={[
            { value: 'member', label: 'Member' },
            { value: 'guest', label: 'Guest' },
          ]}
          onChange={setKind}
        />
        {kind === 'member' ? (
          <p className="footnote">Members see every trip and the whole chat.</p>
        ) : upcoming.length ? (
          <>
            <div className="field">
              <label className="label" htmlFor="invite-trip">
                Trip
              </label>
              <select
                id="invite-trip"
                className="input"
                value={pickedTrip?.id ?? ''}
                onChange={(e) => setTripId(e.target.value)}
              >
                {upcoming.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} · {t.startDate.slice(0, 4)}
                  </option>
                ))}
              </select>
            </div>
            <p className="footnote">
              Guests see only this trip and hear only about it. If they go, they keep it in the app
              for good.
            </p>
          </>
        ) : (
          <p className="footnote">
            Guest invites are for one upcoming trip. Create the next trip first.
          </p>
        )}
        <FormError message={shownError(create.error)} />
        <Button
          icon={<UserPlus size={20} aria-hidden="true" />}
          busy={create.isPending}
          disabled={kind === 'guest' && !pickedTrip}
          onClick={() => create.mutate()}
        >
          {kind === 'guest' ? 'Create guest invite' : 'Create invite link'}
        </Button>
      </div>
    );
  }

  const { url, invite } = created;
  return (
    <div className="card stack invite-made">
      <Qr text={url} />
      <div className="code-box">
        <span>{url}</span>
      </div>
      <p className="footnote">
        Single-use · expires {formatIn(invite.expiresAt, now)} ·{' '}
        {invite.trip
          ? `a guest of ${invite.trip.name}: sees only that trip.`
          : 'members see every trip and the whole chat.'}
      </p>
      <div className="cluster invite-actions">
        <Button
          variant="secondary"
          icon={<Copy size={18} aria-hidden="true" />}
          onClick={() =>
            void copyText(url).then((ok) =>
              toast(ok ? 'Copied' : 'Couldn’t copy. Select the link instead.'),
            )
          }
        >
          Copy link
        </Button>
        {canShare ? (
          <Button
            icon={<Share size={18} aria-hidden="true" />}
            onClick={() =>
              void navigator
                .share({ title: 'Join the gang', text: 'Your invite to our desert trip app:', url })
                .catch(() => undefined)
            }
          >
            Share invite
          </Button>
        ) : null}
      </div>
      <p className="hint">
        The link is shown only now. Lost it? Make another; unused ones can be cancelled below.
      </p>
      <Button variant="plain" onClick={() => setCreated(null)}>
        Make another invite
      </Button>
    </div>
  );
}

function PendingInvites({ invites }: { invites: InviteSummary[] }) {
  const client = useQueryClient();
  const now = useNow();
  const cancel = useMutation({
    mutationFn: (id: string) =>
      api.del<{ invites: InviteSummary[] }>(`/api/admin/invites/${encodeURIComponent(id)}`),
    onSuccess: (r) => client.setQueryData(keys.invites, r.invites),
  });
  const pending = invites.filter((i) => i.status === 'pending');
  if (!pending.length) return null;
  return (
    <Section title="Unused invites" foot="Cancel a link you sent to the wrong place.">
      <div className="list">
        {pending.map((i) => (
          <Row
            key={i.id}
            icon={<Link2 size={18} aria-hidden="true" />}
            title={
              i.kind === 'guest' ? `Guest invite · ${i.trip?.name ?? 'trip'}` : 'Member invite'
            }
            sub={`Made by ${i.createdBy.nickname} ${formatAgo(i.createdAt, now)} · expires ${formatIn(i.expiresAt, now)}`}
            trailing={
              <Button
                small
                variant="quiet"
                busy={cancel.isPending && cancel.variables === i.id}
                onClick={() => cancel.mutate(i.id)}
              >
                Cancel
              </Button>
            }
          />
        ))}
      </div>
      <FormError message={shownError(cancel.error)} />
    </Section>
  );
}

function MemberSheet({ member, onClose }: { member: AdminMember; onClose: () => void }) {
  const me = useMe();
  const client = useQueryClient();
  const now = useNow();
  const toast = useToast();
  const withRecentAuth = useRecentAuth();
  const [code, setCode] = useState<IssuedRecoveryCode | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const refresh = () => {
    void client.invalidateQueries({ queryKey: keys.members });
    void client.invalidateQueries({ queryKey: keys.people });
  };
  const path = `/api/admin/members/${encodeURIComponent(member.id)}`;
  const setAdmin = useMutation({
    mutationFn: (isAdmin: boolean) =>
      withRecentAuth(() => api.put<{ person: Person }>(`${path}/admin`, { isAdmin })),
    onSuccess: () => {
      refresh();
      onClose();
    },
  });
  const remove = useMutation({
    mutationFn: () => api.post<{ person: Person }>(`${path}/remove`),
    onSuccess: () => {
      refresh();
      toast(`${member.nickname} was removed`);
      onClose();
    },
  });
  const restore = useMutation({
    mutationFn: () => api.post<{ person: Person }>(`${path}/restore`),
    onSuccess: () => {
      refresh();
      toast(`${member.nickname} is back in`);
      onClose();
    },
  });
  const recovery = useMutation({
    mutationFn: () => withRecentAuth(() => api.post<IssuedRecoveryCode>(`${path}/recovery-code`)),
    onSuccess: setCode,
  });

  const isMe = member.id === me.id;
  const active = member.status === 'active';
  const canManage = !isMe && !member.isOwner;
  const signIn = [
    member.passkeyCount ? plural(member.passkeyCount, 'passkey') : null,
    member.hasPassword ? 'password' : null,
  ]
    .filter(Boolean)
    .join(' + ');
  const error =
    shownError(setAdmin.error) ??
    shownError(remove.error) ??
    shownError(restore.error) ??
    shownError(recovery.error);

  return (
    <Sheet open onClose={onClose} title={member.nickname} closeLabel="Done">
      <div className="profile-card">
        <Avatar person={member} size={56} />
        <div className="row-main">
          <span className="title">{member.nickname}</span>
          <span className="row-sub">
            {fullName(member)} · {member.username}
          </span>
          <span className="row-sub">{roleLine(member)}</span>
        </div>
      </div>
      <div className="list">
        <Row title="Joined" value={formatDate(member.createdAt, now)} />
        <Row
          title="Last seen"
          value={member.lastSeenAt ? formatAgo(member.lastSeenAt, now) : 'Not yet'}
        />
        <Row title="Signs in with" value={signIn || 'Nothing yet'} />
        {member.invitedBy ? <Row title="Invited by" value={member.invitedBy.nickname} /> : null}
      </div>

      {code ? (
        <div className="card stack-sm" role="status">
          <p className="footnote">One-time recovery code for {member.nickname}</p>
          <p className="big-code">{code.code}</p>
          <p className="hint">
            Give it to {member.nickname} privately, not in the group chat. Works once, until{' '}
            {formatDateTime(code.expiresAt, now)}. They type it in the installed app: Sign in, then
            Use a recovery code.
          </p>
          <Button
            small
            variant="secondary"
            icon={<Copy size={16} aria-hidden="true" />}
            onClick={() => void copyText(code.code).then((ok) => ok && toast('Copied'))}
          >
            Copy code
          </Button>
        </div>
      ) : null}

      {isMe ? (
        <p className="footnote">This is you. Change your own details in You &amp; settings.</p>
      ) : null}
      {member.isOwner && !isMe ? (
        <p className="footnote">The owner can’t be removed or made a regular member.</p>
      ) : null}

      {canManage && active ? (
        <div className="stack-sm">
          {!code ? (
            <Button
              variant="secondary"
              icon={<KeyRound size={18} aria-hidden="true" />}
              busy={recovery.isPending}
              onClick={() => recovery.mutate()}
            >
              Issue recovery code
            </Button>
          ) : null}
          {member.kind === 'member' ? (
            <Button
              variant="quiet"
              busy={setAdmin.isPending}
              onClick={() => setAdmin.mutate(!member.isAdmin)}
            >
              {member.isAdmin ? 'Remove admin' : 'Make admin'}
            </Button>
          ) : null}
          {confirmRemove ? (
            <div className="card stack-sm">
              <p>
                Remove {member.nickname}? Their posts and photos stay; their access ends and they’re
                signed out everywhere.
              </p>
              <Button variant="danger" busy={remove.isPending} onClick={() => remove.mutate()}>
                Remove {member.nickname}
              </Button>
            </div>
          ) : (
            <Button variant="danger" onClick={() => setConfirmRemove(true)}>
              Remove from the group
            </Button>
          )}
        </div>
      ) : null}
      {canManage && !active ? (
        <Button busy={restore.isPending} onClick={() => restore.mutate()}>
          Let {member.nickname} back in
        </Button>
      ) : null}
      <FormError message={error} />
    </Sheet>
  );
}

function SecuritySection() {
  const client = useQueryClient();
  const now = useNow();
  const security = useSecurity();
  const [showBlocked, setShowBlocked] = useState(false);
  const unblock = useMutation({
    mutationFn: (address: string) =>
      api.del<{ blocked: BlockedAddress[] }>(`/api/admin/blocked/${encodeURIComponent(address)}`),
    onSuccess: () => void client.invalidateQueries({ queryKey: keys.security }),
  });
  const data = security.data;
  return (
    <Section title="Security">
      <div className="list">
        <Row
          icon={<ShieldCheck size={18} aria-hidden="true" />}
          title="New-device sign-in alerts"
          sub="Only the account’s owner gets the alert"
          value="On"
        />
        <RowButton
          icon={<ShieldBan size={18} aria-hidden="true" />}
          title="Automatic blocking"
          sub={
            data
              ? `${plural(data.blockedThisWeek, 'address', 'addresses')} this week · scans, failed sign-ins`
              : 'Scans and failed sign-ins'
          }
          value={data?.blocked.length ? `${data.blocked.length} now` : undefined}
          onClick={() => setShowBlocked((s) => !s)}
          chevron
        />
        <Row
          icon={<Timer size={18} aria-hidden="true" />}
          title="Rate-limited sign-in"
          sub="No country blocking · admins work from anywhere"
        />
      </div>
      {showBlocked && data ? (
        data.blocked.length ? (
          <div className="list">
            {data.blocked.map((b) => (
              <Row
                key={b.address}
                title={<span className="mono">{b.address}</span>}
                sub={`${b.reason} · until ${formatDateTime(b.expiresAt, now)}`}
                trailing={
                  <Button
                    small
                    variant="quiet"
                    busy={unblock.isPending && unblock.variables === b.address}
                    onClick={() => unblock.mutate(b.address)}
                  >
                    Unblock
                  </Button>
                }
              />
            ))}
          </div>
        ) : (
          <p className="section-foot">Nothing is blocked right now.</p>
        )
      ) : null}
      <FormError message={shownError(unblock.error)} />
    </Section>
  );
}

function MembersAdmin() {
  const me = useMe();
  const now = useNow();
  const members = useMembers();
  const invites = useInvites();
  const [open, setOpen] = useState<string | null>(null);
  const all = members.data ?? [];
  const active = all.filter((m) => m.status === 'active');
  const gone = all.filter((m) => m.status !== 'active');
  const admins = active.filter((m) => m.isAdmin).map((m) => (m.id === me.id ? 'you' : m.nickname));
  const guests = active.filter((m) => m.kind === 'guest').length;
  const openMember = all.find((m) => m.id === open) ?? null;
  // Guests' chat windows on the current trip: "chat Jan 9 – Feb 6".
  const home = useHome();
  const windows = home.data?.current?.guestChat?.guests ?? [];

  const personRow = (m: AdminMember) => (
    <RowButton
      key={m.id}
      leading={<Avatar person={m} size={40} />}
      title={m.id === me.id ? `${m.nickname} (you)` : m.nickname}
      sub={[
        roleLine(m),
        m.kind === 'guest' ? memberChatLine(windows.find((w) => w.person.id === m.id)) : null,
        m.lastSeenAt ? `seen ${formatAgo(m.lastSeenAt, now)}` : null,
      ]
        .filter(Boolean)
        .join(' · ')}
      onClick={() => setOpen(m.id)}
      chevron
    />
  );

  return (
    <div className="page">
      <NavBar back={{ to: '/settings', label: 'You' }} title="Members & invites" />
      <p className="footnote">Admins only · {listNames(admins)}</p>
      <Section title="Invite someone">
        <InviteCard />
      </Section>
      {invites.data ? <PendingInvites invites={invites.data} /> : null}
      <Section
        title="People"
        aside={
          <span className="footnote">
            {plural(active.length - guests, 'member')}
            {guests ? ` + ${plural(guests, 'guest')}` : ''}
          </span>
        }
        foot="Tap someone to make them an admin, issue a recovery code or remove them. Removed people’s posts and photos stay; their access ends."
      >
        {members.isPending ? <Spinner /> : <div className="list">{active.map(personRow)}</div>}
      </Section>
      {gone.length ? (
        <Section title="Removed or left">
          <div className="list">{gone.map(personRow)}</div>
        </Section>
      ) : null}
      <SecuritySection />
      {openMember ? <MemberSheet member={openMember} onClose={() => setOpen(null)} /> : null}
    </div>
  );
}

/** Admins: invites, people, recovery codes and security. */
export function Members() {
  const me = useMe();
  return me.isAdmin ? <MembersAdmin /> : <NotFound />;
}
