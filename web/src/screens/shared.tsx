import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  AVATAR_MAX_PX,
  PAY_APPS,
  PAY_APP_LABELS,
  type LockScreenPreview,
  type Me,
  type NotifyCategory,
  type PayApp,
  type PayHandles,
  type Person,
} from '@dg/shared/client';
import {
  Bell,
  Camera,
  CircleDollarSign,
  CloudSun,
  Images,
  KeyRound,
  Lock,
  MessageCircle,
  Tent,
  Trash2,
  Trophy,
  type LucideIcon,
} from 'lucide-react';
import { api } from '../api/client';
import { setMe } from '../api/queries';
import { AppIcon, Avatar } from '../components/art';
import { Banner, Button, Field, FormError } from '../components/ui';
import { prepareAvatar } from '../lib/images';
import { peopleChanged } from '../lib/live';
import { shownError, useMe } from '../session';

/** Plain http on a real address: passkeys and notifications won't work. */
export function InsecureBanner() {
  return (
    <Banner tone="warning" title="This address isn’t secure">
      Passkeys, sign-in and notifications need the app’s https:// address. Open it from there.
    </Banner>
  );
}

/** The three promises under "Create your account". */
export function PrivacyList() {
  const items: Array<[ReactNode, string]> = [
    [
      <Lock key="l" size={16} aria-hidden="true" />,
      'We’ll never share anything outside the group.',
    ],
    [
      <Bell key="b" size={16} aria-hidden="true" />,
      'A new-device sign-in to your account alerts you.',
    ],
    [
      <KeyRound key="k" size={16} aria-hidden="true" />,
      'Lost your phone? An admin can give you a one-time recovery code.',
    ],
  ];
  return (
    <ul className="checklist">
      {items.map(([icon, text]) => (
        <li key={text}>
          {icon}
          <span>{text}</span>
        </li>
      ))}
    </ul>
  );
}

/** Suggests a username from a name: "Dustin Hale" → "dustin.hale". */
export function suggestUsername(first: string, last: string): string {
  const part = (s: string) =>
    s
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '');
  return [part(first), part(last)].filter(Boolean).join('.').slice(0, 32).replace(/\.$/, '');
}

// ---- Payment handles ----

const HANDLE_PLACEHOLDERS: Record<PayApp, string> = {
  venmo: '@username',
  cashapp: '$cashtag',
  paypal: '@handle, paypal.me/name, or email',
  zelle: 'Phone or email',
  applecash: 'Phone or email',
};

/** The five optional payment handles (Money's Pay buttons use them). */
export function PayHandlesFields({
  value,
  onChange,
}: {
  value: PayHandles;
  onChange: (next: PayHandles) => void;
}) {
  return (
    <div className="stack">
      {PAY_APPS.map((app) => (
        <Field
          key={app}
          label={PAY_APP_LABELS[app]}
          value={value[app] ?? ''}
          placeholder={HANDLE_PLACEHOLDERS[app]}
          onChange={(e) => onChange({ ...value, [app]: e.target.value })}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          maxLength={64}
        />
      ))}
    </div>
  );
}

/** Drops empty handles before saving. */
export function cleanHandles(h: PayHandles): PayHandles {
  return Object.fromEntries(
    Object.entries(h).filter(([, v]) => typeof v === 'string' && v.trim()),
  ) as PayHandles;
}

// ---- Notifications ----

export const NOTIFY_ROWS: ReadonlyArray<{
  category: NotifyCategory;
  title: string;
  sub: string;
  icon: LucideIcon;
}> = [
  {
    category: 'chat',
    title: 'Chat',
    sub: 'Every chat message · @mentions & @everyone still get through',
    icon: MessageCircle,
  },
  {
    category: 'money',
    title: 'Money',
    sub: 'New pools and payment reminders',
    icon: CircleDollarSign,
  },
  { category: 'prizes', title: 'Games', sub: 'Voting and results', icon: Trophy },
  {
    category: 'media',
    title: 'New photos & videos',
    sub: 'One daily digest, at most',
    icon: Images,
  },
  {
    category: 'trip',
    title: 'Trip alerts',
    sub: 'Changes, reminders, RSVP nudges for your trip',
    icon: Tent,
  },
  {
    category: 'weather',
    title: 'Weather warnings (NWS)',
    sub: 'From 2 weeks before the trip through its end',
    icon: CloudSun,
  },
];

const PREVIEWS: Record<LockScreenPreview, [string, string]> = {
  full: ['Sunny', 'Everyone zip your tents NOW'],
  name: ['Sunny', 'New message'],
  generic: ['Desert Gang', 'New notification'],
};

export const PREVIEW_OPTIONS = [
  { value: 'full', label: 'Name and text' },
  { value: 'name', label: 'Name only' },
  { value: 'generic', label: 'Generic' },
] as const;

/** What a chat notification looks like on the lock screen with each preview choice. */
export function LockScreenSample({ preview }: { preview: LockScreenPreview }) {
  const [title, body] = PREVIEWS[preview];
  return (
    <div className="notif-preview" aria-label={`Example: ${title}, ${body}`} role="img">
      <AppIcon size={36} radius={9} />
      <div className="notif-preview-text">
        <div className="label-row">
          <strong>{title}</strong>
          <span className="caption">now</span>
        </div>
        <span>{body}</span>
      </div>
    </div>
  );
}

// ---- People ----

/** "Owner · Admin", "Admin", "Member", "Left the group". */
export function roleLine(p: Pick<Person, 'isOwner' | 'isAdmin' | 'status'>): string {
  if (p.status === 'removed') return 'Removed';
  if (p.status === 'left') return 'Left the group';
  if (p.isOwner) return 'Owner · Admin';
  if (p.isAdmin) return 'Admin';
  return 'Member';
}

/** Upload or remove the signed-in person's profile photo (cropped square on the phone). */
export function AvatarPicker({
  size = 80,
  previewPerson,
}: {
  size?: number;
  previewPerson?: Pick<Person, 'firstName' | 'lastName' | 'color' | 'avatarUrl'>;
}) {
  const me = useMe();
  const client = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      if (preview) URL.revokeObjectURL(preview);
    };
  }, [preview]);

  const upload = useMutation({
    mutationFn: async (file: File) => {
      const prepared = await prepareAvatar(file, AVATAR_MAX_PX);
      const url = URL.createObjectURL(prepared.blob);
      setPreview(url);
      return (await api.putFile<{ me: Me }>('/api/me/avatar', prepared.blob)).me;
    },
    onSuccess: (updated) => {
      setMe(client, updated);
      peopleChanged(client);
      setPreview(null);
    },
    onError: () => setPreview(null),
  });

  const remove = useMutation({
    mutationFn: async () => (await api.del<{ me: Me }>('/api/me/avatar')).me,
    onSuccess: (updated) => {
      setMe(client, updated);
      peopleChanged(client);
    },
  });

  const base = previewPerson ?? me;
  const shown = preview ? { ...base, avatarUrl: preview } : base;
  const busy = upload.isPending || remove.isPending;

  return (
    <div className="avatar-picker">
      <Avatar person={shown} size={size} />
      <input
        ref={input}
        type="file"
        accept="image/*"
        aria-label="Profile photo"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) {
            remove.reset();
            upload.mutate(file);
          }
        }}
      />
      <div className="cluster">
        <Button
          small
          variant="secondary"
          icon={<Camera size={16} aria-hidden="true" />}
          busy={upload.isPending}
          disabled={busy}
          onClick={() => input.current?.click()}
        >
          {me.avatarUrl ? 'Change photo' : 'Upload photo'}
        </Button>
        {me.avatarUrl ? (
          <Button
            small
            variant="quiet"
            icon={<Trash2 size={16} aria-hidden="true" />}
            busy={remove.isPending}
            disabled={busy}
            onClick={() => {
              upload.reset();
              remove.mutate();
            }}
          >
            Remove
          </Button>
        ) : null}
      </div>
      <FormError message={shownError(upload.error ?? remove.error)} />
    </div>
  );
}
