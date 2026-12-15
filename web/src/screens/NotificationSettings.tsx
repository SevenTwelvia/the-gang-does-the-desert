import { Suspense, lazy, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type LockScreenPreview, type Me, type NotifyCategory } from '@dg/shared/client';
import { BellOff, BellRing } from 'lucide-react';
import { api } from '../api/client';
import { useChatState } from '../api/chat';
import { setMe } from '../api/queries';
import {
  FormError,
  NavBar,
  Row,
  RowButton,
  RowLink,
  Section,
  Segmented,
  SwitchRow,
} from '../components/ui';
import { thisDevice } from '../lib/platform';
import { useMe, useNow } from '../session';
import { muteRowText } from './chat/mute';
import { PushTestButton, usePushControls } from './pushControls';
import { LockScreenSample, NOTIFY_ROWS, PREVIEW_OPTIONS } from './shared';

// The chat's mute sheet comes with the chat screens' code, when first opened.
const MuteSheet = lazy(() => import('./chat/MuteSheet').then((m) => ({ default: m.MuteSheet })));

function usePatchNotifications() {
  const client = useQueryClient();
  const me = useMe();
  return useMutation({
    mutationFn: (
      patch: Partial<Pick<Me, 'lockScreenPreview'>> & {
        notify?: Partial<Me['notify']>;
      },
    ) => api.patch<{ me: Me }>('/api/me', patch),
    onMutate: (patch) =>
      setMe(client, { ...me, ...patch, notify: { ...me.notify, ...patch.notify } } as Me),
    onSuccess: (r) => setMe(client, r.me),
    onError: () => setMe(client, me),
  });
}

export function NotificationSettings() {
  const me = useMe();
  const now = useNow();
  const patch = usePatchNotifications();
  const push = usePushControls();
  const chatState = useChatState();
  const [muteOpen, setMuteOpen] = useState(false);
  const device = thisDevice();

  return (
    <div className="page">
      <NavBar back={{ to: '/settings', label: 'Settings' }} title="Notifications" />

      <Section title="Alerts">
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

      {muteOpen ? (
        <Suspense fallback={null}>
          <MuteSheet open onClose={() => setMuteOpen(false)} />
        </Suspense>
      ) : null}
    </div>
  );
}
