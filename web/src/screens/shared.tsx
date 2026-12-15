import type { ReactNode } from 'react';
import {
  PAY_APPS,
  PAY_APP_LABELS,
  type LockScreenPreview,
  type NotifyCategory,
  type PayApp,
  type PayHandles,
  type Person,
} from '@dg/shared/client';
import {
  Bell,
  CircleDollarSign,
  CloudSun,
  Images,
  KeyRound,
  Lock,
  MessageCircle,
  Tent,
  Trophy,
  type LucideIcon,
} from 'lucide-react';
import { AppIcon } from '../components/art';
import { Banner, Field } from '../components/ui';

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

/** "Owner · Admin", "Admin", "Member", "Guest", "Left the group". */
export function roleLine(p: Pick<Person, 'isOwner' | 'isAdmin' | 'kind' | 'status'>): string {
  if (p.status === 'removed') return 'Removed';
  if (p.status === 'left') return 'Left the group';
  if (p.isOwner) return 'Owner · Admin';
  if (p.isAdmin) return 'Admin';
  return p.kind === 'guest' ? 'Guest' : 'Member';
}
