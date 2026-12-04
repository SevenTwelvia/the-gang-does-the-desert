import { useNavigate } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { LockScreenPreview, Me } from '@dg/shared/client';
import { BellRing } from 'lucide-react';
import { advanceOnboarding } from '../api/actions';
import { api } from '../api/client';
import { setMe } from '../api/queries';
import {
  Banner,
  Button,
  ButtonLink,
  FormError,
  NavBar,
  Row,
  Section,
  Segmented,
  StepProgress,
} from '../components/ui';
import { shownError, useMe } from '../session';
import { PushTestButton, usePushControls } from './pushControls';
import { LockScreenSample, NOTIFY_ROWS, PREVIEW_OPTIONS } from './shared';

/** Step 4 of 4: notifications, with a test so people know they work. */
export function WelcomeNotifications() {
  const me = useMe();
  const client = useQueryClient();
  const navigate = useNavigate();
  const push = usePushControls();

  const preview = useMutation({
    mutationFn: (p: LockScreenPreview) =>
      api.patch<{ me: Me }>('/api/me', { lockScreenPreview: p }),
    onMutate: (p) => setMe(client, { ...me, lockScreenPreview: p }),
    onSuccess: (r) => setMe(client, r.me),
    onError: () => setMe(client, me),
  });
  const next = useMutation({
    mutationFn: () => advanceOnboarding(me, 'tour'),
    onSuccess: (updated) => {
      setMe(client, updated);
      void navigate('/');
    },
  });

  return (
    <main className="screen">
      <NavBar
        back={{ to: '/welcome/install', label: 'Install' }}
        title="Turn on notifications"
        heading={false}
      />
      <StepProgress step={4} />
      <div className="stack-sm">
        <h1 className="h1">Turn on notifications</h1>
        <p className="lede">Know when the gang needs you.</p>
      </div>

      <Section
        title="What you’ll get"
        aside={<span className="footnote">All on · mute anytime</span>}
      >
        <div className="list">
          {NOTIFY_ROWS.map(({ category, title, sub, icon: Icon }) => (
            <Row
              key={category}
              icon={<Icon size={18} aria-hidden="true" />}
              title={title}
              sub={sub}
            />
          ))}
        </div>
      </Section>

      <Section title="Lock-screen previews" foot="Encrypted, so Apple and Google can’t read them.">
        <div className="card stack">
          <LockScreenSample preview={me.lockScreenPreview} />
          <Segmented
            label="Lock-screen previews"
            value={me.lockScreenPreview}
            options={PREVIEW_OPTIONS}
            onChange={(p) => preview.mutate(p)}
          />
        </div>
      </Section>

      {push.state === 'on' ? (
        <div className="stack">
          <Banner tone="success" title="Notifications are on" live>
            On for this device. Change it anytime in You &amp; settings.
          </Banner>
          <PushTestButton controls={push} />
        </div>
      ) : push.state === 'off' ? (
        <div className="stack-sm">
          <Button
            icon={<BellRing size={20} aria-hidden="true" />}
            busy={push.busy}
            disabled={push.loading}
            onClick={push.turnOn}
          >
            Turn on notifications
          </Button>
          <p className="hint center">Your phone will ask. Tap Allow.</p>
        </div>
      ) : push.state === 'needs-install' ? (
        <Banner tone="warning" title="On iPhone, notifications need the Home Screen app.">
          Without it, alerts show inside the app only.{' '}
          <ButtonLink to="/welcome/install" variant="plain" small>
            How to add it
          </ButtonLink>
        </Banner>
      ) : push.state === 'blocked' ? (
        <Banner tone="danger" title="Notifications are blocked">
          Allow them for this app in your phone or browser settings, then come back. Until then,
          alerts show inside the app.
        </Banner>
      ) : (
        <Banner tone="info" title="This browser can’t show notifications">
          Alerts show inside the app.
        </Banner>
      )}
      <FormError message={push.error ?? shownError(next.error)} />

      <div className="screen-footer">
        <Button
          variant={push.state === 'on' ? 'primary' : 'quiet'}
          busy={next.isPending}
          onClick={() => next.mutate()}
        >
          {push.state === 'on' ? 'Continue' : 'Not now'}
        </Button>
      </div>
    </main>
  );
}
