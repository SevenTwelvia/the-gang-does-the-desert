// "Move close time" (Prizes' organizer tools): a camp-time date and time, "Close voting now",
// and "Back to 10 PM the night before" once it was moved. Organizers and admins, until the
// ceremony starts. Moving a closed vote's time into the future reopens it (requirements §9).

import { useId, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { defaultVotingClose, latestVotingClose, type PrizesView } from '@dg/shared/client';
import { errorMessage } from '../../api/client';
import { prizesApi, viewChanged } from '../../api/prizes';
import { useNow } from '../../session';
import { Sheet } from '../../components/Sheet';
import { Button, FormError } from '../../components/ui';
import { useToast } from '../../session';
import { campClock, campDay, fromCampInputs, toCampInputs } from './text';

export function CloseSheet({
  view,
  asked,
  open,
  onClose,
}: {
  view: PrizesView;
  /** The ?trip= the view was asked for (its cache key). */
  asked?: string;
  open: boolean;
  onClose: () => void;
}) {
  return (
    <Sheet open={open} onClose={onClose} title="Move close time">
      <CloseForm view={view} asked={asked} onClose={onClose} />
    </Sheet>
  );
}

function CloseForm({
  view,
  asked,
  onClose,
}: {
  view: PrizesView;
  asked?: string;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const toast = useToast();
  const tz = view.trip.timeZone;
  const start = toCampInputs(view.closesAt, tz);
  const [date, setDate] = useState(start.date);
  const [time, setTime] = useState(start.time);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'save' | 'now' | 'default' | null>(null);
  const dateId = useId();
  const timeId = useId();
  const hintId = useId();

  const latest = latestVotingClose(view.trip);
  const fallback = defaultVotingClose(view.trip);
  // Once the usual close has passed, "Back to 10 PM" would only close voting: "Close voting now"
  // says that plainly.
  const now = useNow();
  const open = view.phase === 'voting';
  const at = (ms: number) => `${campDay(ms, tz)} at ${campClock(ms, tz, true)}`;

  const send = async (closesAt: number | null, which: 'save' | 'now' | 'default') => {
    setBusy(which);
    setError(null);
    try {
      const next = await prizesApi.moveClose(view.trip.id, closesAt);
      viewChanged(client, next, asked);
      toast(
        next.phase === 'closed'
          ? 'Voting is closed'
          : `Voting closes ${campDay(next.closesAt, tz)} at ${campClock(next.closesAt, tz, true)}`,
      );
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const save = () => {
    const ms = fromCampInputs(date, time, tz);
    if (ms === null) return setError('Pick a date and a time.');
    if (ms <= view.opensAt) return setError('Voting can’t close before it opens.');
    if (ms > latest) return setError('Voting has to close within a week after the trip.');
    void send(ms, 'save');
  };

  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <p className="callout">
        {view.phase === 'closed' ? 'Voting closed ' : 'Voting closes '}
        <strong>{at(view.closesAt)}</strong>
        {view.phase === 'closed' ? '. A later time opens it again.' : '.'}
      </p>
      <div className="field-pair pz-close-fields">
        <div className="field">
          <label className="label" htmlFor={dateId}>
            Date
          </label>
          <input
            id={dateId}
            className="input"
            type="date"
            value={date}
            min={toCampInputs(view.opensAt, tz).date}
            max={toCampInputs(latest, tz).date}
            aria-describedby={hintId}
            onChange={(e) => setDate(e.target.value)}
          />
        </div>
        <div className="field">
          <label className="label" htmlFor={timeId}>
            Time
          </label>
          <input
            id={timeId}
            className="input"
            type="time"
            step={60}
            value={time}
            aria-describedby={hintId}
            onChange={(e) => setTime(e.target.value)}
          />
        </div>
      </div>
      <p className="hint" id={hintId}>
        Camp time ({tz.replace(/_/g, ' ')}). Any time after voting opens, up to a week after the
        trip.
      </p>
      <FormError message={error} />
      <Button type="submit" busy={busy === 'save'} disabled={busy !== null}>
        Save close time
      </Button>
      {open ? (
        <Button
          variant="secondary"
          busy={busy === 'now'}
          disabled={busy !== null}
          // A time certainly past (just after voting opened), not this device's guess at now: the
          // server closes voting at its own clock, so a skewed phone can't leave it open.
          onClick={() => void send(view.opensAt + 1, 'now')}
        >
          Close voting now
        </Button>
      ) : null}
      {view.closeMoved && fallback > now ? (
        <Button
          variant="quiet"
          busy={busy === 'default'}
          disabled={busy !== null}
          onClick={() => void send(null, 'default')}
        >
          Back to {campClock(fallback, tz)}{' '}
          {view.trip.endDate > view.trip.startDate ? 'the night before' : 'that day'}
        </Button>
      ) : null}
    </form>
  );
}
