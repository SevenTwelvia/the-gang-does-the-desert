import { useState } from 'react';
import { Navigate, useParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  INVITE_TOKEN_PATTERN,
  PASSWORD_MIN,
  checkFirstName,
  checkLastName,
  checkPassword,
  checkUsername,
  type Me,
  type Ticket,
} from '@dg/shared/client';
import { KeyRound } from 'lucide-react';
import { api, isApiError } from '../api/client';
import { setMe, useBootstrap } from '../api/queries';
import { Button, Field, FormError, NavBar, PasswordField, StepProgress } from '../components/ui';
import { problemWith, useDebounced } from '../lib/hooks';
import { makePasskey, passkeysSupported, type CreationChallenge } from '../lib/passkeys';
import { shownError } from '../session';
import { saveSetupCode, savedSetupCode } from './SetupCode';
import { InsecureBanner, PrivacyList, suggestUsername } from './shared';

type Errors = Partial<Record<'firstName' | 'lastName' | 'username' | 'password', string>>;

/** Step 1 of 4: name, username, and a passkey (or a password as a backup). */
export function CreateAccount({ mode }: { mode: 'setup' | 'invite' }) {
  const { token = '' } = useParams();
  const client = useQueryClient();
  const boot = useBootstrap().data;
  const [setupCode] = useState(savedSetupCode);
  const ticket: Ticket =
    mode === 'setup' ? { type: 'setup', code: setupCode } : { type: 'invite', token };

  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  // Until edited, the username follows the name.
  const [typedUsername, setTypedUsername] = useState<string | null>(null);
  const username = typedUsername ?? suggestUsername(firstName, lastName);
  const [password, setPassword] = useState('');
  const canPasskey = passkeysSupported();
  const [passwordOpen, setPasswordOpen] = useState(!canPasskey);
  const [errors, setErrors] = useState<Errors>({});

  const settled = useDebounced(username, 400);
  const settledValid = checkUsername(settled).ok;
  const availability = useQuery({
    queryKey: ['username-available', mode, token, settled],
    queryFn: () =>
      api.post<{ available: boolean }>('/api/register/username', { ticket, username: settled }),
    enabled: settledValid && (mode === 'invite' || !!setupCode),
    retry: false,
    staleTime: 15_000,
  });
  const taken = settled === username && availability.data?.available === false;
  const available = settled === username && availability.data?.available === true;

  const details = () => ({ ticket, firstName, lastName, username });

  const onDone = (me: Me) => {
    saveSetupCode(null);
    setMe(client, me);
  };
  const onFail = (err: unknown) => {
    if (
      isApiError(err) &&
      err.field &&
      ['firstName', 'lastName', 'username', 'password'].includes(err.field)
    ) {
      setErrors({ [err.field]: err.message });
    }
  };

  const withPasskey = useMutation({
    mutationFn: () =>
      makePasskey(
        () => api.post<CreationChallenge>('/api/register/passkey/options', details()),
        (challengeId, response) =>
          api.post<{ me: Me }>('/api/register/passkey/verify', { challengeId, response }),
      ),
    onSuccess: (r) => onDone(r.me),
    onError: onFail,
  });
  const withPassword = useMutation({
    mutationFn: () => api.post<{ me: Me }>('/api/register/password', { ...details(), password }),
    onSuccess: (r) => onDone(r.me),
    onError: onFail,
  });

  if (mode === 'setup' && !setupCode) return <Navigate to="/setup" replace />;
  if (mode === 'invite' && !INVITE_TOKEN_PATTERN.test(token)) {
    return <Navigate to={`/i/${encodeURIComponent(token)}`} replace />;
  }

  const check = (includePassword: boolean): boolean => {
    const next: Errors = {};
    const first = problemWith(checkFirstName(firstName));
    const last = problemWith(checkLastName(lastName));
    const user = problemWith(checkUsername(username));
    if (first) next.firstName = first;
    if (last) next.lastName = last;
    if (user) next.username = user;
    else if (taken) next.username = 'That username is taken. Try another.';
    if (includePassword) {
      const pw = problemWith(checkPassword(password));
      if (pw) next.password = pw;
    }
    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const startPasskey = () => {
    withPassword.reset();
    if (check(false)) withPasskey.mutate();
  };
  const startPassword = () => {
    withPasskey.reset();
    if (check(true)) withPassword.mutate();
  };

  const busy = withPasskey.isPending || withPassword.isPending;
  const failure = withPasskey.error ?? withPassword.error;
  const fieldError = isApiError(failure) && failure.field && failure.field in errors;
  const formError = fieldError ? null : shownError(failure);
  const back =
    mode === 'setup'
      ? { to: '/setup', label: 'Setup' }
      : { to: `/i/${encodeURIComponent(token)}`, label: 'Invite' };

  return (
    <main className="screen">
      <NavBar back={back} title="Create your account" heading={false} />
      <StepProgress step={1} />
      <div className="stack-sm">
        <h1 className="h1">Create your account</h1>
        <p className="lede">No email or phone number needed.</p>
      </div>
      {boot && !boot.secureContext ? <InsecureBanner /> : null}
      <form
        className="stack"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (passwordOpen) startPassword();
          else startPasskey();
        }}
      >
        <Field
          label="First name"
          value={firstName}
          onChange={(e) => setFirstName(e.target.value)}
          autoComplete="given-name"
          autoCapitalize="words"
          enterKeyHint="next"
          required
          error={errors.firstName}
        />
        <Field
          label="Last name"
          value={lastName}
          onChange={(e) => setLastName(e.target.value)}
          autoComplete="family-name"
          autoCapitalize="words"
          enterKeyHint="next"
          error={errors.lastName}
        />
        <Field
          label="Username"
          value={username}
          onChange={(e) => setTypedUsername(e.target.value.toLowerCase())}
          autoComplete="username"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          required
          error={errors.username}
          aside={
            // Always present, so screen readers announce the result as it changes.
            <span aria-live="polite">
              {available ? (
                <span className="field-ok">Available</span>
              ) : taken ? (
                <span className="field-error">Taken</span>
              ) : null}
            </span>
          }
          hint="People see your nickname first; your real name shows on your profile. Your username is for signing in with a password."
        />

        {canPasskey ? (
          <div className="card stack">
            <div className="cluster">
              <span className="row-icon">
                <KeyRound size={18} aria-hidden="true" />
              </span>
              <div className="row-main">
                <span className="row-title">
                  <strong>Sign in with a passkey</strong>
                </span>
                <span className="row-sub">Face ID or your fingerprint. Nothing to remember.</span>
              </div>
            </div>
            <Button busy={withPasskey.isPending} disabled={busy} onClick={startPasskey}>
              Create a passkey
            </Button>
          </div>
        ) : (
          <p className="callout muted">
            This browser can’t make passkeys, so you’ll sign in with a password. You can add a
            passkey later on a phone that has one.
          </p>
        )}

        {canPasskey && !passwordOpen ? (
          <Button variant="plain" onClick={() => setPasswordOpen(true)}>
            Use a password instead
          </Button>
        ) : null}

        {passwordOpen ? (
          <div className="stack">
            <PasswordField
              label={username ? `Password for ${username}` : 'Password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="new-password"
              minLength={PASSWORD_MIN}
              error={errors.password}
              hint={`A backup for phones that can’t use passkeys. Pick one you don’t use anywhere else, at least ${PASSWORD_MIN} characters.`}
            />
            <Button
              variant={canPasskey ? 'secondary' : 'primary'}
              busy={withPassword.isPending}
              disabled={busy}
              onClick={startPassword}
            >
              Create account with password
            </Button>
          </div>
        ) : null}
        <FormError message={formError} />
      </form>
      <PrivacyList />
    </main>
  );
}
