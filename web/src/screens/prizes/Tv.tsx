// The TV (/tv; owner, Dec 6): a TV, projector or any browser shows the ceremony without an
// account. It asks for the 6-character code from the host's phone (Present on TV), joins with
// POST /api/tv/join (which gives this browser its own read-only TV sign-in, a cookie for that
// trip's ceremony only), then shows presenter mode without controls, asking for the ceremony
// every TV_POLL_MS (no live channel). When the TV sign-in ends (it expired, the host stopped
// TVs, or the ceremony ended over an hour ago) it goes back to the code form. Signed in or out
// makes no difference here.

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Tv as TvIcon } from 'lucide-react';
import { TV_CODE_LENGTH, type CeremonyView } from '@dg/shared/client';
import { errorMessage } from '../../api/client';
import { ceremonyApi, ceremonyKeys, useTvCeremony } from '../../api/ceremony';
import { AppIcon } from '../../components/art';
import { cleanTvCode } from './ceremonyText';
import { Stage } from './Stage';

export function Tv() {
  const client = useQueryClient();
  const query = useTvCeremony();
  const leave = useMutation({
    mutationFn: () => ceremonyApi.tvLeave(),
    onSettled: () => client.setQueryData(ceremonyKeys.tv, null),
  });

  // The page title says what this tab is, for the TV's tab strip.
  useEffect(() => {
    const before = document.title;
    document.title = 'Ceremony · TV';
    return () => {
      document.title = before;
    };
  }, []);

  const view = query.data;
  if (view === undefined) {
    return (
      <main className="cer-dark cer-tv cer-tv-center">
        {query.error ? (
          <>
            <h1 className="cer-tv-rest-title">Can’t reach the app</h1>
            <p className="cer-tv-rest-sub">Check the TV’s connection. It keeps trying.</p>
          </>
        ) : (
          <p role="status" className="cer-tv-rest-sub">
            Loading
          </p>
        )}
      </main>
    );
  }
  if (view === null) {
    return <CodeForm onJoined={(v) => client.setQueryData(ceremonyKeys.tv, v)} />;
  }
  return (
    <main className="cer-main">
      <Stage
        view={view}
        exit={
          <button
            type="button"
            className="cer-tv-btn"
            disabled={leave.isPending}
            onClick={() => leave.mutate()}
          >
            Use another code
          </button>
        }
      />
      {query.error ? (
        <p className="cer-tv-offline" role="status">
          Lost the connection. Trying again…
        </p>
      ) : null}
    </main>
  );
}

function CodeForm({ onJoined }: { onJoined: (v: CeremonyView) => void }) {
  const [code, setCode] = useState('');
  const [short, setShort] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const join = useMutation({
    mutationFn: (c: string) => ceremonyApi.tvJoin(c),
    onSuccess: onJoined,
    onError: () => input.current?.select(),
  });
  const ready = code.length === TV_CODE_LENGTH;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (join.isPending) return;
    if (!ready) {
      setShort(true);
      input.current?.focus();
      return;
    }
    join.mutate(code);
  };
  const error = join.error
    ? errorMessage(join.error)
    : short && !ready
      ? `Type all ${TV_CODE_LENGTH} characters of the code.`
      : null;
  return (
    <main className="cer-dark cer-tv cer-tv-center">
      <form className="cer-code" onSubmit={submit} noValidate>
        <AppIcon size={72} />
        <h1 className="cer-code-title">Show the ceremony</h1>
        <label className="cer-code-label" htmlFor="tv-code">
          Enter the code from the host’s phone
        </label>
        <input
          id="tv-code"
          ref={input}
          className="cer-code-input"
          value={code}
          onChange={(e) => {
            setCode(cleanTvCode(e.target.value));
            setShort(false);
            if (join.error) join.reset();
          }}
          autoComplete="off"
          autoCapitalize="characters"
          autoCorrect="off"
          spellCheck={false}
          inputMode="text"
          maxLength={TV_CODE_LENGTH + 4}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? 'tv-code-error' : 'tv-code-hint'}
          // A TV's first screen: the box is the only thing to do here.
          autoFocus
        />
        {error ? (
          <p id="tv-code-error" className="cer-tv-error" role="alert">
            {error}
          </p>
        ) : (
          <p id="tv-code-hint" className="cer-code-hint">
            <TvIcon aria-hidden="true" />
            The host gets it from Prizes: Present on TV.
          </p>
        )}
        <button type="submit" className="cer-tv-start" disabled={join.isPending}>
          {join.isPending ? 'Joining…' : 'Show the ceremony'}
        </button>
      </form>
    </main>
  );
}
