import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { Bootstrap, Me } from '@dg/shared/client';
import { KeyRound } from 'lucide-react';
import { api, errorMessage, isApiError } from './api/client';
import { keys, serverNow, setMe } from './api/queries';
import { Button, FormError, PasswordField } from './components/ui';
import { Sheet } from './components/Sheet';
import {
  PasskeyCancelled,
  checkPasskey,
  passkeysSupported,
  type RequestChallenge,
} from './lib/passkeys';

// ---- The signed-in person ----

const MeContext = createContext<Me | null>(null);

export function MeProvider({ me, children }: { me: Me; children: ReactNode }) {
  return <MeContext.Provider value={me}>{children}</MeContext.Provider>;
}

/** The signed-in person. Only used on screens behind the sign-in gate. */
export function useMe(): Me {
  const me = useContext(MeContext);
  if (!me) throw new Error('useMe() outside the signed-in part of the app');
  return me;
}

/** The current time on the server's clock, refreshed every so often for "expires in" lines. */
export function useNow(everyMs = 30_000): number {
  const [now, setNow] = useState(serverNow);
  useEffect(() => {
    const t = window.setInterval(() => setNow(serverNow()), everyMs);
    return () => window.clearInterval(t);
  }, [everyMs]);
  return now;
}

// ---- Errors worth showing ----

/** Thrown when someone closes the "Confirm it's you" sheet. */
export class ReauthCancelled extends Error {
  constructor() {
    super('');
    this.name = 'ReauthCancelled';
  }
}

/** The message to show for an error, or null when there's nothing to say (a closed prompt). */
export function shownError(err: unknown): string | null {
  if (!err) return null;
  if (err instanceof ReauthCancelled) return null;
  if (err instanceof PasskeyCancelled) return err.message || null;
  if (isApiError(err)) return errorMessage(err);
  if (err instanceof Error && err.message) return err.message;
  return errorMessage(err);
}

// ---- "Confirm it's you" before sensitive changes ----

interface ConfirmOptions {
  /** The next step needs a fresh tap (making a passkey), so ask for one after confirming. */
  gesture?: boolean;
  /** Ask even if the last sign-in looks recent (the server disagreed). */
  force?: boolean;
}

type Confirm = (opts?: ConfirmOptions) => Promise<boolean>;
const ReauthContext = createContext<Confirm | null>(null);

interface Pending {
  resolve: (ok: boolean) => void;
  gesture: boolean;
}

export function ReauthProvider({ children }: { children: ReactNode }) {
  const client = useQueryClient();
  const [pending, setPending] = useState<Pending | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const pendingRef = useRef<Pending | null>(null);

  const confirm = useCallback<Confirm>(
    (opts = {}) => {
      const me = client.getQueryData<Bootstrap>(keys.bootstrap)?.me;
      if (!opts.force && me && me.recentAuthUntil - serverNow() > 30_000) {
        return Promise.resolve(true);
      }
      return new Promise<boolean>((resolve) => {
        const p = { resolve, gesture: !!opts.gesture };
        pendingRef.current?.resolve(false);
        pendingRef.current = p;
        setConfirmed(false);
        setPending(p);
      });
    },
    [client],
  );

  const finish = (ok: boolean) => {
    pendingRef.current?.resolve(ok);
    pendingRef.current = null;
    setPending(null);
  };

  return (
    <ReauthContext.Provider value={confirm}>
      {children}
      {pending ? (
        <ConfirmItsYou
          confirmed={confirmed}
          onConfirmed={(me) => {
            setMe(client, me);
            if (pending.gesture) setConfirmed(true);
            else finish(true);
          }}
          onContinue={() => finish(true)}
          onCancel={() => finish(false)}
        />
      ) : null}
    </ReauthContext.Provider>
  );
}

/**
 * Runs a sensitive change, first asking the person to confirm it's them if their last sign-in
 * wasn't recent. Throws ReauthCancelled if they close the sheet.
 */
export function useRecentAuth() {
  const confirm = useContext(ReauthContext);
  if (!confirm) throw new Error('useRecentAuth() outside ReauthProvider');
  return useCallback(
    async <T,>(run: () => Promise<T>, opts: { gesture?: boolean } = {}): Promise<T> => {
      if (!(await confirm(opts))) throw new ReauthCancelled();
      try {
        return await run();
      } catch (err) {
        if (!isApiError(err, 'recent_auth_required')) throw err;
        if (!(await confirm({ ...opts, force: true }))) throw new ReauthCancelled();
        return run();
      }
    },
    [confirm],
  );
}

function ConfirmItsYou({
  confirmed,
  onConfirmed,
  onContinue,
  onCancel,
}: {
  confirmed: boolean;
  onConfirmed: (me: Me) => void;
  onContinue: () => void;
  onCancel: () => void;
}) {
  const me = useMe();
  const [password, setPassword] = useState('');
  const canPasskey = me.passkeyCount > 0 && passkeysSupported();

  const passkey = useMutation({
    mutationFn: () =>
      checkPasskey(
        () => api.post<RequestChallenge>('/api/auth/reauth/passkey/options'),
        (challengeId, response) =>
          api.post<{ me: Me }>('/api/auth/reauth/passkey/verify', { challengeId, response }),
      ),
    onSuccess: (r) => onConfirmed(r.me),
  });
  const withPassword = useMutation({
    mutationFn: () => api.post<{ me: Me }>('/api/auth/reauth/password', { password }),
    onSuccess: (r) => {
      setPassword('');
      onConfirmed(r.me);
    },
  });
  const error = shownError(passkey.error) ?? shownError(withPassword.error);

  return (
    <Sheet open onClose={onCancel} title="Confirm it’s you">
      {confirmed ? (
        <>
          <p>Thanks, that’s you. Carry on where you were.</p>
          <Button onClick={onContinue}>Continue</Button>
        </>
      ) : (
        <>
          <p className="lede">
            For your security, confirm it’s you before changing how you sign in.
          </p>
          {canPasskey ? (
            <Button
              icon={<KeyRound size={20} aria-hidden="true" />}
              busy={passkey.isPending}
              onClick={() => {
                withPassword.reset();
                passkey.mutate();
              }}
            >
              Use your passkey
            </Button>
          ) : null}
          {me.hasPassword ? (
            <form
              className="stack"
              onSubmit={(e) => {
                e.preventDefault();
                passkey.reset();
                if (password) withPassword.mutate();
              }}
            >
              {canPasskey ? <div className="divider">or</div> : null}
              <input
                type="text"
                name="username"
                autoComplete="username"
                value={me.username}
                readOnly
                hidden
              />
              <PasswordField
                label="Your password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
              <Button
                type="submit"
                variant={canPasskey ? 'secondary' : 'primary'}
                busy={withPassword.isPending}
              >
                Confirm with password
              </Button>
            </form>
          ) : null}
          {!canPasskey && !me.hasPassword ? (
            <p>
              This device can’t use your passkey. Open the app on the phone you made it on, or ask
              an admin for a recovery code.
            </p>
          ) : null}
          <FormError message={error} />
        </>
      )}
    </Sheet>
  );
}

// ---- Short confirmations ("Copied", "Saved") ----

const ToastContext = createContext<(message: string) => void>(() => undefined);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [message, setMessage] = useState<string | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const show = useCallback((m: string) => {
    window.clearTimeout(timer.current);
    setMessage(m);
    timer.current = window.setTimeout(() => setMessage(null), 2600);
  }, []);
  return (
    <ToastContext.Provider value={show}>
      {children}
      <div className="visually-hidden" role="status" aria-live="polite">
        {message}
      </div>
      {message ? (
        <div className="toast" aria-hidden="true">
          {message}
        </div>
      ) : null}
    </ToastContext.Provider>
  );
}

export function useToast(): (message: string) => void {
  return useContext(ToastContext);
}
