import { useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Download, EllipsisVertical, Share, SquarePlus } from 'lucide-react';
import { advanceOnboarding } from '../api/actions';
import { setMe } from '../api/queries';
import { AppIcon } from '../components/art';
import { Banner, Button, FormError, NavBar, Segmented, StepProgress } from '../components/ui';
import { useInstallPrompt } from '../lib/install';
import { installPlatform, isStandalone, type InstallPlatform } from '../lib/platform';
import { shownError, useMe } from '../session';

const PLATFORMS = [
  { value: 'iphone', label: 'iPhone' },
  { value: 'android', label: 'Android' },
  { value: 'computer', label: 'Computer' },
] as const;

function Steps({ items }: { items: Array<{ title: ReactNode; text: string }> }) {
  return (
    <ol className="steps-list">
      {items.map((s, i) => (
        <li key={i}>
          <span className="step-num" aria-hidden="true">
            {i + 1}
          </span>
          <div className="row-main">
            <span className="row-title">
              <strong>{s.title}</strong>
            </span>
            <span className="row-sub">{s.text}</span>
          </div>
        </li>
      ))}
    </ol>
  );
}

/** Step 3 of 4 (and later from Settings): put the app on the Home Screen. */
export function InstallGuide({ onboarding = false }: { onboarding?: boolean }) {
  const me = useMe();
  const client = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const [platform, setPlatform] = useState<InstallPlatform>(installPlatform);
  const install = useInstallPrompt();
  const standalone = isStandalone();
  const saved = (location.state as { saved?: boolean } | null)?.saved;

  const next = useMutation({
    mutationFn: () => advanceOnboarding(me, 'notifications'),
    onSuccess: (updated) => {
      setMe(client, updated);
      void navigate('/welcome/notifications');
    },
  });

  const installButton = install.canPrompt ? (
    <Button
      variant="secondary"
      icon={<Download size={20} aria-hidden="true" />}
      onClick={() => void install.prompt()}
    >
      Install app
    </Button>
  ) : null;

  const Wrapper = onboarding ? 'main' : 'div';
  return (
    <Wrapper className={onboarding ? 'screen' : 'page'}>
      <NavBar
        back={
          onboarding
            ? { to: '/welcome/profile', label: 'Profile' }
            : { to: '/settings/account', label: 'Account' }
        }
        title="Add to Home Screen"
        heading={false}
      />
      {onboarding ? <StepProgress step={3} /> : null}
      {saved ? <Banner tone="success" title="Profile saved" live /> : null}
      <div className="stack-sm">
        <h1 className="h1">Add to Home Screen</h1>
        <p className="lede">So Desert Gang opens like a regular app.</p>
      </div>

      {standalone || install.installed ? (
        <Banner tone="success" title="You’re using the installed app">
          Nothing more to do here.
        </Banner>
      ) : (
        <>
          <Segmented
            label="Your device"
            value={platform}
            options={PLATFORMS}
            onChange={setPlatform}
          />
          {platform === 'iphone' ? (
            <div className="stack">
              <Banner
                tone="warning"
                title="Notifications only work from the Home Screen app on iPhone."
              >
                Skip it and alerts only show inside the app.
              </Banner>
              <Steps
                items={[
                  {
                    title: (
                      <>
                        Tap Share <Share size={16} aria-hidden="true" className="inline-icon" />
                      </>
                    ),
                    text: 'In Safari’s toolbar. Not there? Tap ••• first.',
                  },
                  {
                    title: (
                      <>
                        Tap “Add to Home Screen”{' '}
                        <SquarePlus size={16} aria-hidden="true" className="inline-icon" />
                      </>
                    ),
                    text: 'Scroll down if needed, then tap Add.',
                  },
                  { title: 'Open Desert Gang', text: 'On your Home Screen. Sign in once more.' },
                ]}
              />
            </div>
          ) : platform === 'android' ? (
            <div className="stack">
              <Banner tone="info" title="Notifications work in Chrome too.">
                The app opens full screen and is easy to find.
              </Banner>
              {installButton}
              <Steps
                items={[
                  {
                    title: (
                      <>
                        Open Chrome’s menu{' '}
                        <EllipsisVertical size={16} aria-hidden="true" className="inline-icon" />
                      </>
                    ),
                    text: 'The three-dot button at the top right.',
                  },
                  {
                    title: 'Tap “Install app”',
                    text: 'Or “Add to Home screen.” Then tap Install.',
                  },
                  { title: 'Open Desert Gang', text: 'From your home screen. You stay signed in.' },
                ]}
              />
            </div>
          ) : (
            <div className="stack">
              <Banner tone="info" title="Optional on a computer.">
                The app works fine in a browser tab too.
              </Banner>
              {installButton}
              <Steps
                items={[
                  {
                    title: 'Chrome or Edge',
                    text: 'Click the install button at the right end of the address bar, then Install.',
                  },
                  { title: 'Safari on a Mac', text: 'Choose File, then Add to Dock.' },
                  { title: 'Open Desert Gang', text: 'From your apps or the Dock.' },
                ]}
              />
            </div>
          )}
        </>
      )}

      {onboarding ? (
        <div className="screen-footer">
          <FormError message={shownError(next.error)} />
          <Button busy={next.isPending} onClick={() => next.mutate()}>
            {standalone ? 'Continue' : 'I’ve installed it'}
          </Button>
          {!standalone ? (
            <Button variant="plain" disabled={next.isPending} onClick={() => next.mutate()}>
              Not now
            </Button>
          ) : null}
          <div className="install-reminder">
            <AppIcon size={32} radius={8} />
            <p className="footnote">
              No pressure. Until it’s installed, Home shows a reminder with these steps.
            </p>
          </div>
        </div>
      ) : null}
    </Wrapper>
  );
}
