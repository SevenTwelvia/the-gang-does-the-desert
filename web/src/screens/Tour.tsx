import { useEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { Me } from '@dg/shared/client';
import { api } from '../api/client';
import { setMe } from '../api/queries';
import { Button } from '../components/ui';

export const TOUR_STEPS = [
  {
    title: 'Home',
    text: 'The trip at a glance: countdown, weather for the trip dates and directions to the off-ramp. Past trips live here too.',
  },
  {
    title: 'Money',
    text: 'Pools for firewood, food and gear. Pledge, pay with your usual app, then tap “I paid.” It counts once the collector taps “Received.”',
  },
  {
    title: 'Media',
    text: 'Everyone’s photos and videos, by day. Uploads pick up where they left off whenever the app is open.',
  },
  {
    title: 'Chat',
    text: 'One group chat with GIFs, voice notes, polls and pins. Mute it anytime.',
  },
  {
    title: 'Prizes',
    text: 'Vote in the Desert Olympics during the trip. The winners are revealed at the ceremony.',
  },
] as const;

export function useTour(me: Me) {
  const client = useQueryClient();
  const [step, setStep] = useState(0);
  const done = useMutation({
    mutationFn: () => api.patch<{ me: Me }>('/api/me', { onboardingStep: 'done' }),
    // Close the tour straight away; the server catches up.
    onMutate: () => setMe(client, { ...me, onboardingStep: 'done' }),
    onSuccess: (r) => setMe(client, r.me),
  });
  return {
    active: me.onboardingStep === 'tour',
    step,
    setStep,
    finish: () => done.mutate(),
  };
}

/** The quick tour of the five tabs, shown once after onboarding. */
export function Tour({
  step,
  setStep,
  finish,
  steps,
}: {
  step: number;
  setStep: (n: number) => void;
  finish: () => void;
  steps: typeof TOUR_STEPS;
}) {
  const current = steps[step] ?? steps[0];
  const last = step === steps.length - 1;
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, [step]);
  return (
    <section className="tour-card card stack-sm" aria-label="Quick tour" aria-live="polite">
      {step === 0 ? (
        <div>
          <p className="section-title">Welcome to the gang</p>
          <p className="footnote">A quick look at the five tabs.</p>
        </div>
      ) : null}
      <p className="caption">
        {step + 1} of {steps.length}
      </p>
      <h2 className="title" ref={heading} tabIndex={-1}>
        {current.title}
      </h2>
      <p className="callout">{current.text}</p>
      <div className="tour-actions">
        <Button variant="plain" onClick={finish}>
          Skip tour
        </Button>
        <Button small onClick={() => (last ? finish() : setStep(step + 1))}>
          {last ? 'Done' : 'Next'}
        </Button>
      </div>
    </section>
  );
}
