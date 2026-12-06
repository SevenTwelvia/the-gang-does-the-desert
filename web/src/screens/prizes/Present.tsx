// Presenter mode (/prizes/present?trip=; mockup Ceremony-TV): the ceremony full screen on this
// device, for a laptop on a projector or a TV's browser that's signed in. The host drives it with
// → / Space / Page Down (next) and ← / Page Up (back), or the buttons; anyone else just watches.
// Phones follow along through the live event, like this screen.

import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { Maximize, Minimize } from 'lucide-react';
import { isApiError } from '../../api/client';
import { useCeremony } from '../../api/ceremony';
import { useRefetchAt } from '../../lib/refetchAt';
import { canGoBack } from './ceremonyText';
import { useTripParam, withTrip } from './parts';
import { Stage, useCeremonyMoves } from './Stage';

const NEXT_KEYS = new Set(['ArrowRight', ' ', 'PageDown']);
const BACK_KEYS = new Set(['ArrowLeft', 'PageUp']);

/**
 * Whether a key press belongs to whatever has focus (a field's keys, a button's or link's Enter).
 * Space always steps, even on the Full screen or Back button a mouse click left focused: the
 * handler's preventDefault stops that button's own Space click.
 */
function ownedByFocus(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null;
  if (!t || t === document.body) return false;
  if (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName)) return true;
  return e.key === 'Enter' && (t.tagName === 'BUTTON' || t.tagName === 'A');
}

export function Present() {
  const tripParam = useTripParam();
  const query = useCeremony(tripParam);
  const view = query.data;
  const moves = useCeremonyMoves(view, tripParam);
  const exitTo = withTrip('/prizes', tripParam);
  const isHost = !!view?.isHost && view.status === 'live';
  // Outside the tab bar, so this watches the close itself: that's when organizers can start it.
  useRefetchAt([view?.status === 'none' ? view.closesAt : null]);

  useEffect(() => {
    if (!isHost) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey || ownedByFocus(e)) return;
      if (NEXT_KEYS.has(e.key)) {
        e.preventDefault();
        moves.next();
      } else if (BACK_KEYS.has(e.key)) {
        e.preventDefault();
        moves.back();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isHost, moves]);

  const exit = (
    <>
      <FullScreenButton />
      <Link to={exitTo} className="cer-tv-exit">
        Exit presenter mode
      </Link>
    </>
  );

  if (!view) {
    return (
      <main className="cer-dark cer-tv cer-tv-center">
        {query.error ? (
          <>
            <h1 className="cer-tv-rest-title">
              {isApiError(query.error, 'not_found')
                ? 'That ceremony isn’t here'
                : 'Couldn’t load the ceremony'}
            </h1>
            <p className="cer-tv-rest-sub">
              {isApiError(query.error, 'not_found')
                ? 'It’s not a trip you can see.'
                : 'Check your connection, then try again.'}
            </p>
            <Link to={exitTo} className="cer-tv-exit">
              Exit presenter mode
            </Link>
          </>
        ) : (
          <p role="status" className="cer-tv-rest-sub">
            Loading the ceremony
          </p>
        )}
      </main>
    );
  }

  return (
    <main className="cer-main">
      <Stage
        view={view}
        controls={
          isHost
            ? {
                next: { label: moves.label, onClick: moves.next },
                back: { onClick: moves.back, disabled: !canGoBack(view) },
                busy: moves.busy,
                error: moves.error,
              }
            : null
        }
        waiting={
          view.status === 'none' && view.canHost ? (
            <>
              <button
                type="button"
                className="cer-tv-start"
                onClick={moves.start}
                disabled={moves.busy}
              >
                Start ceremony
              </button>
              {moves.error ? (
                <p className="cer-tv-error" role="alert">
                  {moves.error}
                </p>
              ) : null}
            </>
          ) : null
        }
        exit={exit}
      />
    </main>
  );
}

/** Full screen on and off, where the browser allows it (no button where it doesn't). */
function FullScreenButton() {
  const [on, setOn] = useState(() => !!document.fullscreenElement);
  useEffect(() => {
    const onChange = () => setOn(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', onChange);
    return () => {
      document.removeEventListener('fullscreenchange', onChange);
      // Leaving presenter mode leaves full screen too.
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    };
  }, []);
  if (!document.fullscreenEnabled) return null;
  return (
    <button
      type="button"
      className="cer-tv-btn"
      onClick={() => {
        if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
        else void document.documentElement.requestFullscreen().catch(() => undefined);
      }}
    >
      {on ? <Minimize aria-hidden="true" /> : <Maximize aria-hidden="true" />}
      {on ? 'Leave full screen' : 'Full screen'}
    </button>
  );
}
