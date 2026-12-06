// "Add evidence" on a nominee: a written reason, photos and videos from this trip's Media (own
// included), or chat messages (own included). People going, while voting is open, not on a
// nominee they're part of (the button only shows when the server says they can). The mockup's
// upload button isn't built: evidence photos come from Media ("Upload it to Media first").

import { useId, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  EVIDENCE_BATCH_MAX,
  REASON_MAX,
  checkReason,
  nomineeTitle,
  type PrizeNominee,
} from '@dg/shared/client';
import { errorMessage } from '../../api/client';
import { categoryChanged, prizesApi, type EvidenceInput } from '../../api/prizes';
import { Sheet } from '../../components/Sheet';
import { Button, FormError, Segmented } from '../../components/ui';
import { useToast } from '../../session';
import { MediaPicker, MessagePicker } from './pickers';

type Source = 'reason' | 'media' | 'chat';

export function EvidenceSheet({
  nominee,
  onClose,
  tripId,
  timeZone,
}: {
  /** The nominee it's for; null: closed. */
  nominee: PrizeNominee | null;
  onClose: () => void;
  tripId: string;
  timeZone: string;
}) {
  return (
    <Sheet open={nominee !== null} onClose={onClose} title="Add evidence">
      {nominee ? (
        <EvidenceForm nominee={nominee} tripId={tripId} timeZone={timeZone} onClose={onClose} />
      ) : null}
    </Sheet>
  );
}

/** What the form sends, or what's missing (pure; tested in forms.test.ts). */
export function evidenceInput(
  source: Source,
  f: { reason: string; mediaIds: string[]; messageIds: string[] },
): { ok: true; body: EvidenceInput } | { ok: false; error: string } {
  if (source === 'reason') {
    const r = checkReason(f.reason);
    return r.ok ? { ok: true, body: { reason: r.value } } : { ok: false, error: r.error };
  }
  if (source === 'media') {
    return f.mediaIds.length
      ? { ok: true, body: { mediaIds: f.mediaIds } }
      : { ok: false, error: 'Pick a photo or video.' };
  }
  return f.messageIds.length
    ? { ok: true, body: { messageIds: f.messageIds } }
    : { ok: false, error: 'Pick a message.' };
}

/**
 * The photos, videos and messages that are this nominee's already: its own, and its evidence.
 * The pickers show them, marked and not pickable (pure; tested in forms.test.ts).
 */
export function evidenceTaken(nominee: PrizeNominee): { mediaIds: string[]; messageIds: string[] } {
  const mediaIds = new Set<string>();
  const messageIds = new Set<string>();
  if (nominee.media) mediaIds.add(nominee.media.id);
  if (nominee.message) messageIds.add(nominee.message.id);
  for (const e of nominee.evidence) {
    if (e.media) mediaIds.add(e.media.id);
    if (e.message) messageIds.add(e.message.id);
  }
  return { mediaIds: [...mediaIds], messageIds: [...messageIds] };
}

function EvidenceForm({
  nominee,
  tripId,
  timeZone,
  onClose,
}: {
  nominee: PrizeNominee;
  tripId: string;
  timeZone: string;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const toast = useToast();
  const [source, setSource] = useState<Source>('reason');
  const [reason, setReason] = useState('');
  const [mediaIds, setMediaIds] = useState<string[]>([]);
  const [messageIds, setMessageIds] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const reasonId = useId();
  const pickId = useId();
  const title = nomineeTitle(nominee);
  const taken = evidenceTaken(nominee);

  const submit = async () => {
    const checked = evidenceInput(source, { reason, mediaIds, messageIds });
    if (!checked.ok) return setError(checked.error);
    setBusy(true);
    setError(null);
    try {
      const next = await prizesApi.addEvidence(nominee.id, checked.body);
      categoryChanged(client, next);
      toast(`Added as evidence for ${title}`);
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
        For <strong>{title}</strong>
        {nominee.forText ? ` · ${nominee.forText}` : ''}
      </p>
      <Segmented
        label="Kind of evidence"
        value={source}
        onChange={(v) => {
          setSource(v);
          setError(null);
        }}
        options={[
          { value: 'reason', label: 'Reason' },
          { value: 'media', label: 'From Media' },
          { value: 'chat', label: 'From chat' },
        ]}
      />
      {source === 'reason' ? (
        <div className="field">
          <label className="label" htmlFor={reasonId}>
            Why?
          </label>
          <textarea
            id={reasonId}
            className="input textarea"
            rows={3}
            value={reason}
            maxLength={REASON_MAX + 40}
            placeholder="Day 1, noon: nine of us under one patch of shade."
            onChange={(e) => setReason(e.target.value)}
          />
        </div>
      ) : (
        <div className="stack-sm">
          <p className="label" id={pickId}>
            {source === 'media'
              ? `Photos and videos from this trip (up to ${EVIDENCE_BATCH_MAX})`
              : `Messages from the chat (up to ${EVIDENCE_BATCH_MAX})`}
          </p>
          {source === 'media' ? (
            <MediaPicker
              tripId={tripId}
              purpose="evidence"
              multi
              max={EVIDENCE_BATCH_MAX}
              value={mediaIds}
              onChange={setMediaIds}
              taken={taken.mediaIds}
              labelId={pickId}
            />
          ) : (
            <MessagePicker
              tripId={tripId}
              purpose="evidence"
              timeZone={timeZone}
              multi
              max={EVIDENCE_BATCH_MAX}
              value={messageIds}
              onChange={setMessageIds}
              taken={taken.messageIds}
              labelId={pickId}
            />
          )}
        </div>
      )}
      <FormError message={error} />
      <Button type="submit" busy={busy}>
        Add evidence
      </Button>
    </form>
  );
}
