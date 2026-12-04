import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useMutation } from '@tanstack/react-query';
import { APP_NAME } from '@dg/shared/client';
import { api } from '../api/client';
import { useBootstrap } from '../api/queries';
import { AppIcon } from '../components/art';
import { Banner, Button, Field } from '../components/ui';
import { shownError } from '../session';
import { InsecureBanner } from './shared';

const KEY = 'dg-setup-code';

/** The setup code is kept for this tab only, until the owner's account exists. */
export function savedSetupCode(): string {
  try {
    return sessionStorage.getItem(KEY) ?? '';
  } catch {
    return '';
  }
}

export function saveSetupCode(code: string | null): void {
  try {
    if (code) sessionStorage.setItem(KEY, code);
    else sessionStorage.removeItem(KEY);
  } catch {
    // Without storage the owner just types the code again if the page reloads.
  }
}

/** First run: whoever enters the code from the app's logs becomes the owner and first admin. */
export function SetupCode() {
  const navigate = useNavigate();
  const boot = useBootstrap().data;
  const [code, setCode] = useState(savedSetupCode);
  const verify = useMutation({
    mutationFn: (value: string) => api.post('/api/setup/verify', { code: value }),
    onSuccess: (_r, value) => {
      saveSetupCode(value);
      void navigate('/setup/account');
    },
  });
  const error = shownError(verify.error);

  return (
    <main className="screen">
      <div className="screen-hero">
        <AppIcon size={88} />
        <h1 className="h1">Set up {APP_NAME}</h1>
        <p className="lede">
          You’re the first one here. Enter the setup code to become the app’s owner and first admin.
        </p>
      </div>
      {boot && !boot.secureContext ? <InsecureBanner /> : null}
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          const value = code.trim();
          if (value) verify.mutate(value);
        }}
      >
        <Field
          label="Setup code"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          className="input-code"
          autoComplete="one-time-code"
          autoCapitalize="characters"
          autoCorrect="off"
          spellCheck={false}
          required
          error={error}
          hint="It’s in the app’s logs (in TrueNAS: Apps, then the app, then Logs). A new code is made each time the app restarts, so use the newest one."
        />
        <Button type="submit" busy={verify.isPending} disabled={!code.trim()}>
          Continue
        </Button>
      </form>
      <Banner tone="info" title="What happens next">
        You’ll create your account (no email or phone number needed), then invite the gang from You
        &amp; settings.
      </Banner>
    </main>
  );
}
