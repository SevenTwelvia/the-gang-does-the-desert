// The + menu's sheets: a new poll (a question and 2–10 options) and sharing live location (for
// 15 minutes, an hour, or until stopped; the position is asked for inside the tap).

import { useEffect, useId, useRef, useState } from 'react';
import {
  POLL_OPTIONS_MAX,
  POLL_OPTIONS_MIN,
  POLL_OPTION_MAX,
  POLL_QUESTION_MAX,
  cleanLine,
  type LiveLocationMinutes,
} from '@dg/shared/client';
import { MapPin, Plus, X } from 'lucide-react';
import { Sheet } from '../../components/Sheet';
import { Button, Field, FormError, Segmented } from '../../components/ui';
import { currentPosition, type Position } from '../../lib/liveLocation';

/** Checks a poll before it goes: the cleaned question and options, or what to fix. */
export function checkPoll(
  question: string,
  options: readonly string[],
): { ok: true; question: string; options: string[] } | { ok: false; error: string } {
  const q = cleanLine(question);
  if (!q) return { ok: false, error: 'Write the question.' };
  if ([...q].length > POLL_QUESTION_MAX) {
    return { ok: false, error: `Keep the question under ${POLL_QUESTION_MAX + 1} characters.` };
  }
  const opts = options.map(cleanLine).filter(Boolean);
  if (opts.length < POLL_OPTIONS_MIN) return { ok: false, error: 'Add at least two options.' };
  if (opts.length > POLL_OPTIONS_MAX) {
    return { ok: false, error: `Polls have up to ${POLL_OPTIONS_MAX} options.` };
  }
  if (opts.some((o) => [...o].length > POLL_OPTION_MAX)) {
    return { ok: false, error: `Keep each option under ${POLL_OPTION_MAX + 1} characters.` };
  }
  const lower = opts.map((o) => o.toLocaleLowerCase());
  if (new Set(lower).size < lower.length) return { ok: false, error: 'Two options are the same.' };
  return { ok: true, question: q, options: opts };
}

function PollForm({
  onSend,
  onClose,
}: {
  onSend: (poll: { question: string; options: string[] }) => void;
  onClose: () => void;
}) {
  const id = useId();
  const [question, setQuestion] = useState('');
  const [options, setOptions] = useState<string[]>(['', '']);
  const [error, setError] = useState<string | null>(null);
  const setOption = (i: number, v: string) =>
    setOptions((list) => list.map((o, j) => (j === i ? v : o)));
  return (
    <form
      className="stack poll-form"
      onSubmit={(e) => {
        e.preventDefault();
        const checked = checkPoll(question, options);
        if (!checked.ok) {
          setError(checked.error);
          return;
        }
        onSend({ question: checked.question, options: checked.options });
        onClose();
      }}
    >
      <Field
        label="Question"
        value={question}
        maxLength={POLL_QUESTION_MAX}
        placeholder="Ceremony start time Sat?"
        autoComplete="off"
        onChange={(e) => {
          setQuestion(e.target.value);
          setError(null);
        }}
      />
      <fieldset className="poll-options-edit">
        <legend className="label">Options</legend>
        {options.map((o, i) => (
          <div key={i} className="poll-option-edit">
            <input
              id={`${id}-o${i}`}
              className="input"
              value={o}
              maxLength={POLL_OPTION_MAX}
              autoComplete="off"
              aria-label={`Option ${i + 1}`}
              placeholder={`Option ${i + 1}`}
              onChange={(e) => {
                setOption(i, e.target.value);
                setError(null);
              }}
            />
            {options.length > POLL_OPTIONS_MIN ? (
              <button
                type="button"
                className="icon-button"
                aria-label={`Remove option ${i + 1}`}
                onClick={() => setOptions((list) => list.filter((_, j) => j !== i))}
              >
                <X size={18} aria-hidden="true" />
              </button>
            ) : null}
          </div>
        ))}
        {options.length < POLL_OPTIONS_MAX ? (
          <Button
            small
            variant="quiet"
            icon={<Plus size={18} aria-hidden="true" />}
            onClick={() => setOptions((list) => [...list, ''])}
          >
            Add an option
          </Button>
        ) : null}
      </fieldset>
      <p className="footnote muted">
        One pick each, changeable until you close it. Only counts show, never who picked what.
      </p>
      <FormError message={error} />
      <Button type="submit">Send poll</Button>
    </form>
  );
}

export function PollSheet({
  open,
  onClose,
  onSend,
}: {
  open: boolean;
  onClose: () => void;
  onSend: (poll: { question: string; options: string[] }) => void;
}) {
  return (
    <Sheet open={open} onClose={onClose} title="New poll">
      {open ? <PollForm onSend={onSend} onClose={onClose} /> : null}
    </Sheet>
  );
}

type HowLong = '15' | '60' | 'until';

const HOW_LONG: ReadonlyArray<{ value: HowLong; label: string }> = [
  { value: '15', label: '15 minutes' },
  { value: '60', label: '1 hour' },
  { value: 'until', label: 'Until I stop' },
];

function minutesOf(v: HowLong): LiveLocationMinutes {
  return v === '15' ? 15 : v === '60' ? 60 : null;
}

function LocationForm({
  onShare,
  onClose,
}: {
  onShare: (minutes: LiveLocationMinutes, at: Position) => void;
  onClose: () => void;
}) {
  const [howLong, setHowLong] = useState<HowLong>('60');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Cancelling while the position is still coming (Cancel, the backdrop, Escape) closes the
  // sheet and unmounts this form: the position that arrives after that shares nothing.
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  return (
    <div className="stack location-form">
      <Segmented
        label="How long to share"
        value={howLong}
        options={HOW_LONG}
        onChange={setHowLong}
      />
      <p className="callout muted">
        Updates while your app is open. Everyone in the chat sees where you are until it ends.
      </p>
      <FormError message={error} />
      <Button
        busy={busy}
        icon={<MapPin size={20} aria-hidden="true" />}
        onClick={() => {
          if (busy) return;
          setBusy(true);
          setError(null);
          // Asked inside the tap, so the browser's permission prompt shows.
          currentPosition()
            .then((at) => {
              if (!alive.current) return;
              onShare(minutesOf(howLong), at);
              onClose();
            })
            .catch((err: unknown) => {
              if (alive.current)
                setError(err instanceof Error ? err.message : 'Your location isn’t available.');
            })
            .finally(() => {
              if (alive.current) setBusy(false);
            });
        }}
      >
        Share
      </Button>
    </div>
  );
}

export function LocationSheet({
  open,
  onClose,
  onShare,
}: {
  open: boolean;
  onClose: () => void;
  onShare: (minutes: LiveLocationMinutes, at: Position) => void;
}) {
  return (
    <Sheet open={open} onClose={onClose} title="Share live location">
      {open ? <LocationForm onShare={onShare} onClose={onClose} /> : null}
    </Sheet>
  );
}
