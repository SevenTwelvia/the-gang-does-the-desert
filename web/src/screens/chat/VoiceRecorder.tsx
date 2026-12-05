// Voice notes (design/mockups/Chat-Voice.dc.html): the mic button and the recording panel above
// the message box. Phones: press and hold to record, slide up to lock, let go to stop (then
// listen before sending); slide left to throw it away. Computers (and a quick tap): click to
// start, already locked, and stop with the button. Up to 5:00, then it stops by itself.

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { VOICE_MAX_MS, formatClock } from '@dg/shared/client';
import { Lock, Mic, Pause, Play, Send, Trash2 } from 'lucide-react';
import { LIVE_BARS, type VoiceSession, type VoiceState } from '../../lib/voice';

/** Sliding this far up locks the recording; this far left throws it away. */
const LOCK_PX = 60;
const CANCEL_PX = 80;
/** A tap this short starts a locked recording instead of a hold. */
const TAP_MS = 350;

export function useVoice(session: VoiceSession): VoiceState {
  return useSyncExternalStore(session.subscribe, session.get);
}

/** The mic button, shown while the message box is empty. */
export function MicButton({ session }: { session: VoiceSession }) {
  const st = useVoice(session);
  const hold = useRef<{ x: number; y: number; at: number } | null>(null);
  /** When a touch last ended: the click that follows it isn't a second tap. */
  const touchedAt = useRef(-Infinity);
  const holding = (st.phase === 'starting' || st.phase === 'recording') && !st.locked;
  const busy = !holding && st.phase !== 'idle' && st.phase !== 'error';

  if (busy) {
    // The panel above has the controls (Stop, Send, Delete) while a note is under way.
    return (
      <span className="composer-round composer-send composer-mic-busy" aria-hidden="true">
        <Mic size={22} />
      </span>
    );
  }

  const end = (e: ReactPointerEvent, stop: boolean) => {
    const h = hold.current;
    // A mouse's pointer-up isn't a hold ending: the click that follows starts a recording.
    if (!h) return;
    touchedAt.current = performance.now();
    hold.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (!stop) {
      session.cancel();
      return;
    }
    // A quick tap: keep recording, locked, like on a computer.
    if (performance.now() - h.at < TAP_MS) session.lock();
    else session.stop();
  };

  return (
    <button
      type="button"
      className={
        holding
          ? 'composer-round composer-send is-recording'
          : 'composer-round composer-send composer-mic'
      }
      aria-label={holding ? 'Recording. Let go to stop, slide up to lock' : 'Record a voice note'}
      onPointerDown={(e) => {
        if (e.pointerType === 'mouse') return;
        touchedAt.current = performance.now();
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        hold.current = { x: e.clientX, y: e.clientY, at: performance.now() };
        // Asked inside the touch: iPhone only offers the microphone then.
        void session.start(false);
      }}
      onPointerMove={(e) => {
        const h = hold.current;
        if (!h) return;
        if (h.y - e.clientY > LOCK_PX) {
          hold.current = null;
          session.lock();
        } else if (h.x - e.clientX > CANCEL_PX) {
          end(e, false);
        }
      }}
      onPointerUp={(e) => end(e, true)}
      onPointerCancel={(e) => end(e, true)}
      onContextMenu={(e) => e.preventDefault()}
      onClick={() => {
        // Touches were handled as a hold; mice and keyboards click to start (locked).
        if (performance.now() - touchedAt.current < 800) return;
        void session.start(true);
      }}
    >
      <Mic size={22} aria-hidden="true" />
    </button>
  );
}

/** Bars whose heights follow the levels (set through refs: the CSP allows no style attributes). */
function Bars({
  values,
  className,
  played,
}: {
  values: number[];
  className: string;
  played?: number;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const bars = ref.current?.children;
    if (!bars) return;
    for (let i = 0; i < bars.length; i++) {
      const v = Math.max(0.08, Math.min(1, values[i] ?? 0));
      (bars[i] as HTMLElement).style.height = `${Math.round(v * 100)}%`;
    }
  }, [values]);
  const upTo = played === undefined ? -1 : Math.round(played * values.length);
  return (
    <span ref={ref} className={className} aria-hidden="true">
      {values.map((_, i) => (
        <span key={i} className={i < upTo ? 'is-played' : undefined} />
      ))}
    </span>
  );
}

function Recording({ st, session }: { st: VoiceState; session: VoiceSession }) {
  const levels = Array.from(
    { length: LIVE_BARS },
    (_, i) => st.levels[st.levels.length - LIVE_BARS + i] ?? 0,
  );
  return (
    <section className="voice-panel" aria-label="Recording a voice note">
      <div className="voice-panel-head">
        <span className="voice-rec">
          <span className="voice-rec-dot" aria-hidden="true" />
          {st.phase === 'starting' ? 'Starting the microphone…' : 'Recording'}
        </span>
        <span className="voice-panel-note">Up to {formatClock(VOICE_MAX_MS)}</span>
      </div>
      <div className="voice-clock" aria-hidden="true">
        <span className="voice-clock-now">{formatClock(st.elapsedMs)}</span>
        <span className="voice-clock-max">/ {formatClock(VOICE_MAX_MS)}</span>
      </div>
      <span className="visually-hidden" role="timer">
        {formatClock(st.elapsedMs)} of {formatClock(VOICE_MAX_MS)}
      </span>
      <Bars values={levels} className="voice-levels" />
      <p className="voice-hint">
        <Lock size={14} aria-hidden="true" />
        <span>{st.locked ? 'Locked' : 'Hold to record, slide up to lock'}</span>
      </p>
      <div className="voice-actions">
        <button
          type="button"
          className="voice-round voice-delete"
          aria-label="Delete this recording"
          onClick={() => session.cancel()}
        >
          <Trash2 size={22} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="voice-stop"
          aria-label="Stop recording"
          disabled={st.phase !== 'recording'}
          onClick={() => session.stop()}
        >
          <span aria-hidden="true" />
        </button>
        <span className="voice-spacer" />
      </div>
    </section>
  );
}

function Review({
  st,
  session,
  transcripts,
  onSend,
}: {
  st: VoiceState;
  session: VoiceSession;
  transcripts: boolean;
  onSend: (st: VoiceState) => void;
}) {
  const audio = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [at, setAt] = useState(0);
  const duration = st.durationMs;
  // The recording plays from a short-lived address, let go of when it changes or closes.
  useEffect(() => {
    const el = audio.current;
    if (!st.blob || !el) return;
    const u = URL.createObjectURL(st.blob);
    el.src = u;
    return () => {
      el.removeAttribute('src');
      URL.revokeObjectURL(u);
    };
  }, [st.blob]);
  const tooShort = duration < 500;
  const shown = Math.min(at, duration);
  return (
    <section className="voice-panel" aria-label="Review your voice note">
      <div className="voice-panel-head">
        <span className="voice-review-title">Listen before sending</span>
        <span className="voice-panel-note">{formatClock(duration)}</span>
      </div>
      <div className="voice-review-row">
        <button
          type="button"
          className="voice-review-play"
          aria-label={playing ? 'Pause your voice note' : 'Play your voice note'}
          onClick={() => {
            const el = audio.current;
            if (!el) return;
            if (el.paused) void el.play().catch(() => setPlaying(false));
            else el.pause();
          }}
        >
          {playing ? (
            <Pause size={20} fill="currentColor" aria-hidden="true" />
          ) : (
            <Play size={20} fill="currentColor" aria-hidden="true" />
          )}
        </button>
        <span className="voice-review-track">
          <Bars
            values={st.peaks.length ? st.peaks : Array.from({ length: 30 }, () => 0.2)}
            className="voice-review-wave"
            played={duration ? shown / duration : 0}
          />
          <input
            className="voice-seek"
            type="range"
            min={0}
            max={Math.max(1, duration)}
            step={100}
            value={shown}
            aria-label="Scrub through the voice note"
            aria-valuetext={`${formatClock(shown)} of ${formatClock(duration)}`}
            onChange={(e) => {
              const ms = Number(e.target.value);
              setAt(ms);
              if (audio.current) audio.current.currentTime = ms / 1000;
            }}
          />
        </span>
      </div>
      <div className="voice-review-times" aria-hidden="true">
        <span>{formatClock(shown)}</span>
        <span>{formatClock(duration)}</span>
      </div>
      <audio
        ref={audio}
        preload="auto"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => {
          setPlaying(false);
          setAt(0);
        }}
        onTimeUpdate={(e) => setAt(Math.round(e.currentTarget.currentTime * 1000))}
      />
      {tooShort ? (
        <p className="voice-hint" role="alert">
          That was too short to send. Record again, a little longer.
        </p>
      ) : transcripts ? (
        <p className="voice-hint">Transcript will be made privately on our server after sending</p>
      ) : null}
      <div className="voice-actions">
        <button
          type="button"
          className="voice-round voice-delete"
          aria-label="Delete this voice note"
          onClick={() => session.cancel()}
        >
          <Trash2 size={22} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="voice-again"
          onClick={() => {
            audio.current?.pause();
            void session.start(true);
          }}
        >
          <Mic size={18} aria-hidden="true" />
          Record again
        </button>
        <button
          type="button"
          className="voice-send"
          disabled={tooShort || !st.blob}
          onClick={() => {
            audio.current?.pause();
            onSend(st);
          }}
        >
          <Send size={20} aria-hidden="true" />
          Send
        </button>
      </div>
    </section>
  );
}

/** The panel above the message box: recording, then "Listen before sending". */
export function VoicePanel({
  session,
  transcripts,
  onSend,
}: {
  session: VoiceSession;
  transcripts: boolean;
  onSend: (st: VoiceState) => void;
}) {
  const st = useVoice(session);
  if (st.phase === 'idle') return null;
  if (st.phase === 'error') {
    return (
      <div className="voice-error" role="alert">
        <Mic size={18} aria-hidden="true" />
        <span>{st.error}</span>
        <button type="button" className="link-button" onClick={() => session.dismiss()}>
          OK
        </button>
      </div>
    );
  }
  if (st.phase === 'review') {
    return <Review st={st} session={session} transcripts={transcripts} onSend={onSend} />;
  }
  return <Recording st={st} session={session} />;
}
