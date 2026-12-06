// "Add a nominee" (mockup Prizes-Nominate): what kind (only the kinds the category takes), then
// who or what (people going, a team, a write-in, a photo or video from this trip's Media, or a
// chat message), an optional "for" line and optional evidence. Yourself, a team you're on, and
// your own photos and messages can't be picked (requirements §9). The same nominee twice is
// refused by the server ("Already nominated: add evidence instead").

import { useId, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Image, MessageSquareText, Sparkles, User, Users } from 'lucide-react';
import {
  EVIDENCE_BATCH_MAX,
  NOMINEE_FOR_MAX,
  REASON_MAX,
  TEAM_MAX,
  TEAM_MIN,
  WRITEIN_MAX,
  checkNomineeFor,
  checkReason,
  checkWriteIn,
  kindAllowed,
  type NomineeKind,
  type PrizeCategorySummary,
} from '@dg/shared/client';
import { errorMessage } from '../../api/client';
import { categoryChanged, prizesApi, type NomineeInput } from '../../api/prizes';
import { Sheet } from '../../components/Sheet';
import { Button, FormError, cx } from '../../components/ui';
import { useToast } from '../../session';
import { MediaPicker, MessagePicker, PeoplePicker, radioKeys, radioTabIndex } from './pickers';

const KINDS: ReadonlyArray<{ kind: NomineeKind; label: string; icon: typeof User }> = [
  { kind: 'person', label: 'Person', icon: User },
  { kind: 'team', label: 'Team', icon: Users },
  { kind: 'writein', label: 'Write-in', icon: Sparkles },
  { kind: 'media', label: 'Photo or video', icon: Image },
  { kind: 'message', label: 'Chat message', icon: MessageSquareText },
];

export function NominateSheet({
  open,
  onClose,
  category,
  tripId,
  timeZone,
}: {
  open: boolean;
  onClose: () => void;
  category: PrizeCategorySummary;
  tripId: string;
  timeZone: string;
}) {
  return (
    <Sheet open={open} onClose={onClose} title="Add a nominee">
      <NominateForm category={category} tripId={tripId} timeZone={timeZone} onClose={onClose} />
    </Sheet>
  );
}

/** What the form would send, or what's missing. Pure, so it's tested (forms.test.ts). */
export function nomineeInput(f: {
  kind: NomineeKind;
  people: string[];
  writeIn: string;
  forText: string;
  mediaId: string | null;
  messageId: string | null;
  reason: string;
  mediaIds: string[];
  messageIds: string[];
}): { ok: true; body: NomineeInput } | { ok: false; error: string } {
  const body: NomineeInput = { kind: f.kind };
  if (f.kind === 'person') {
    if (f.people.length !== 1) return { ok: false, error: 'Pick who.' };
    body.userIds = f.people;
  } else if (f.kind === 'team') {
    if (f.people.length < TEAM_MIN) return { ok: false, error: 'Pick 2 or more for a team.' };
    if (f.people.length > TEAM_MAX)
      return { ok: false, error: `A team is up to ${TEAM_MAX} people.` };
    body.userIds = f.people;
  } else if (f.kind === 'writein') {
    const w = checkWriteIn(f.writeIn);
    if (!w.ok) return { ok: false, error: w.error };
    body.name = w.value;
  } else if (f.kind === 'media') {
    if (!f.mediaId) return { ok: false, error: 'Pick a photo or video.' };
    body.mediaId = f.mediaId;
  } else {
    if (!f.messageId) return { ok: false, error: 'Pick a message.' };
    body.messageId = f.messageId;
  }
  if (f.kind !== 'media' && f.kind !== 'message') {
    const fr = checkNomineeFor(f.forText);
    if (!fr.ok) return { ok: false, error: fr.error };
    if (fr.value) body.forText = fr.value;
  }
  const evidence: NonNullable<NomineeInput['evidence']> = {};
  if (f.reason.trim()) {
    const r = checkReason(f.reason);
    if (!r.ok) return { ok: false, error: r.error };
    evidence.reason = r.value;
  }
  if (f.mediaIds.length) evidence.mediaIds = f.mediaIds;
  if (f.messageIds.length) evidence.messageIds = f.messageIds;
  if (Object.keys(evidence).length) body.evidence = evidence;
  return { ok: true, body };
}

function NominateForm({
  category,
  tripId,
  timeZone,
  onClose,
}: {
  category: PrizeCategorySummary;
  tripId: string;
  timeZone: string;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const toast = useToast();
  const kinds = KINDS.filter((k) => kindAllowed(category.kinds, k.kind));
  const [kind, setKind] = useState<NomineeKind>(kinds[0]?.kind ?? 'person');
  const [people, setPeople] = useState<string[]>([]);
  const [writeIn, setWriteIn] = useState('');
  const [forText, setForText] = useState('');
  const [mediaId, setMediaId] = useState<string | null>(null);
  const [messageId, setMessageId] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [evMedia, setEvMedia] = useState<string[]>([]);
  const [evMessages, setEvMessages] = useState<string[]>([]);
  const [more, setMore] = useState<'media' | 'chat' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const kindsId = useId();
  const whoId = useId();
  const forId = useId();
  const writeId = useId();
  const writeHint = useId();
  const reasonId = useId();
  const evId = useId();

  const pickKind = (k: NomineeKind) => {
    // A person and a team share the people picked (one stays when going back to a person).
    if (k === 'person' && people.length > 1) setPeople(people.slice(0, 1));
    setKind(k);
    setError(null);
  };

  const submit = async () => {
    const checked = nomineeInput({
      kind,
      people,
      writeIn,
      forText,
      mediaId,
      messageId,
      reason,
      mediaIds: evMedia,
      messageIds: evMessages,
    });
    if (!checked.ok) return setError(checked.error);
    setBusy(true);
    setError(null);
    try {
      const next = await prizesApi.nominate(category.id, checked.body);
      categoryChanged(client, next);
      toast('Added. It’s on the ballot now.');
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="stack pz-form"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <p className="pz-sheet-sub">
        <span aria-hidden="true">{category.emoji}</span> {category.name}
      </p>
      {kinds.length > 1 ? (
        <div
          role="radiogroup"
          aria-label="What kind of nominee"
          id={kindsId}
          className="pz-kinds"
          onKeyDown={radioKeys}
        >
          {kinds.map(({ kind: k, label, icon: Icon }, i) => (
            <button
              key={k}
              type="button"
              role="radio"
              aria-checked={kind === k}
              tabIndex={radioTabIndex(
                kind === k,
                i === 0,
                kinds.some((x) => x.kind === kind),
              )}
              className={cx('pz-kind', kind === k && 'is-on')}
              onClick={() => pickKind(k)}
            >
              <Icon size={20} aria-hidden="true" />
              {label}
            </button>
          ))}
        </div>
      ) : null}

      {kind === 'person' || kind === 'team' ? (
        <div className="stack-sm">
          <p className="label" id={whoId}>
            {kind === 'person' ? (
              <>
                Who? <span className="muted">Anyone going this year, guests too.</span>
              </>
            ) : (
              <>
                Who’s on the team? <span className="muted">Pick 2 or more.</span>
              </>
            )}
          </p>
          <PeoplePicker
            tripId={tripId}
            multi={kind === 'team'}
            value={people}
            onChange={setPeople}
            labelId={whoId}
          />
        </div>
      ) : null}

      {kind === 'writein' ? (
        <div className="field">
          <label className="label" htmlFor={writeId}>
            Who or what
          </label>
          <input
            id={writeId}
            className="input"
            value={writeIn}
            maxLength={WRITEIN_MAX + 20}
            placeholder="e.g. the wind"
            aria-describedby={writeHint}
            onChange={(e) => setWriteIn(e.target.value)}
          />
          <p className="hint" id={writeHint}>
            Pets, objects, the weather: anything that isn’t a member. Like “the wind” or “Big Mike’s
            dog Waffles”.
          </p>
        </div>
      ) : null}

      {kind === 'person' || kind === 'team' || kind === 'writein' ? (
        <div className="field">
          <label className="label" htmlFor={forId}>
            For
          </label>
          <input
            id={forId}
            className="input"
            value={forText}
            maxLength={NOMINEE_FOR_MAX + 20}
            placeholder={
              kind === 'writein' ? 'optional, e.g. stealing a whole tri-tip' : 'e.g. the taco bar'
            }
            onChange={(e) => setForText(e.target.value)}
          />
        </div>
      ) : null}

      {kind === 'media' ? (
        <div className="stack-sm">
          <p className="label" id={whoId}>
            Pick from this trip’s Media
          </p>
          <MediaPicker
            tripId={tripId}
            purpose="nominate"
            multi={false}
            value={mediaId ? [mediaId] : []}
            onChange={(ids) => setMediaId(ids[0] ?? null)}
            labelId={whoId}
          />
        </div>
      ) : null}

      {kind === 'message' ? (
        <div className="stack-sm">
          <p className="label" id={whoId}>
            Pick a message
          </p>
          <MessagePicker
            tripId={tripId}
            purpose="nominate"
            timeZone={timeZone}
            multi={false}
            value={messageId ? [messageId] : []}
            onChange={(ids) => setMessageId(ids[0] ?? null)}
            labelId={whoId}
          />
        </div>
      ) : null}

      <div className="stack-sm pz-ev-form">
        <p className="label" id={evId}>
          Evidence <span className="muted">(optional; others can add more later)</span>
        </p>
        <label className="visually-hidden" htmlFor={reasonId}>
          Why? Add a reason
        </label>
        <textarea
          id={reasonId}
          className="input textarea"
          rows={2}
          value={reason}
          maxLength={REASON_MAX + 40}
          placeholder="Why? Add a reason"
          onChange={(e) => setReason(e.target.value)}
        />
        <div className="cluster" role="group" aria-labelledby={evId}>
          <Button
            small
            variant={more === 'media' ? 'primary' : 'secondary'}
            aria-expanded={more === 'media'}
            onClick={() => setMore(more === 'media' ? null : 'media')}
          >
            From Media{evMedia.length ? ` (${evMedia.length})` : ''}
          </Button>
          <Button
            small
            variant={more === 'chat' ? 'primary' : 'secondary'}
            aria-expanded={more === 'chat'}
            onClick={() => setMore(more === 'chat' ? null : 'chat')}
          >
            From chat{evMessages.length ? ` (${evMessages.length})` : ''}
          </Button>
        </div>
        {more === 'media' ? (
          <MediaPicker
            tripId={tripId}
            purpose="evidence"
            multi
            max={EVIDENCE_BATCH_MAX}
            value={evMedia}
            onChange={setEvMedia}
            labelId={evId}
          />
        ) : null}
        {more === 'chat' ? (
          <MessagePicker
            tripId={tripId}
            purpose="evidence"
            timeZone={timeZone}
            multi
            max={EVIDENCE_BATCH_MAX}
            value={evMessages}
            onChange={setEvMessages}
            labelId={evId}
          />
        ) : null}
      </div>

      <FormError message={error} />
      <Button type="submit" busy={busy}>
        Add nominee
      </Button>
    </form>
  );
}
