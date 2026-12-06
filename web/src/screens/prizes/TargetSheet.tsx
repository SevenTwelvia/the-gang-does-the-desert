// Prizes from Chat and Media (requirements §9; mockups Chat-Actions, Media-Viewer, Desktop-Media,
// Media-BestOf): "Nominate for Photo of the Trip" / "Nominate for Quote of the Trip" and "Use as
// prize evidence" on a photo, video or chat message, and select mode's "Use as prize evidence"
// for up to 20 photos and videos at once. GET /api/prizes/targets says what to offer (only while
// voting is open and the viewer is going); nothing shows when it offers nothing.

import { useState } from 'react';
import { Link } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Paperclip, Trophy } from 'lucide-react';
import { EVIDENCE_BATCH_MAX, type PrizeTargets } from '@dg/shared/client';
import { api, errorMessage } from '../../api/client';
import { mediaChanged } from '../../api/media';
import { categoryChanged, prizesApi, usePrizes } from '../../api/prizes';
import { Sheet } from '../../components/Sheet';
import { FormError, RowButton, cx } from '../../components/ui';
import { useToast } from '../../session';
import { canUseAsEvidence, evidenceOptions, nominateLabel, nominateOptions } from './elsewhere';
import { withTrip } from './parts';

/** One photo or video, or one chat message. */
export type PrizeTarget = { mediaId: string } | { messageId: string };

export type TargetMode = 'nominate' | 'evidence';

function targetKey(t: PrizeTarget | null) {
  if (!t) return ['prizes', 'targets', 'none'] as const;
  return 'mediaId' in t
    ? (['prizes', 'targets', 'media', t.mediaId] as const)
    : (['prizes', 'targets', 'message', t.messageId] as const);
}

/**
 * Select mode asks about every picked photo at once (`mediaIds`): a nominee is "already" only
 * when all of them are its evidence, and one hidden or processing pick offers nothing (the
 * server would refuse the whole batch).
 */
function targetsQuery(target: PrizeTarget, mediaIds: string[] | undefined) {
  if ('mediaId' in target && mediaIds && mediaIds.length > 1) {
    return {
      key: ['prizes', 'targets', 'media-batch', ...mediaIds] as const,
      params: new URLSearchParams({ mediaIds: mediaIds.join(',') }),
    };
  }
  return { key: targetKey(target), params: new URLSearchParams(target) };
}

/**
 * What Prizes offers for a photo, video or message. Asks the server only while the trip's voting
 * is open and the viewer is going (`tripId`: the item's trip; none: the current trip).
 */
export function usePrizeOffer(
  target: PrizeTarget | null,
  opts: { tripId?: string; enabled?: boolean } = {},
) {
  const enabled = (opts.enabled ?? true) && target !== null;
  const view = usePrizes(opts.tripId, { enabled });
  const open = view.data?.phase === 'voting' && view.data.can.nominate;
  const targets = useQuery({
    queryKey: targetKey(target),
    enabled: enabled && open,
    staleTime: 10_000,
    queryFn: () => {
      const q = new URLSearchParams(target ?? {});
      return api.get<PrizeTargets>(`/api/prizes/targets?${q}`);
    },
  });
  const data = enabled && open ? targets.data : undefined;
  return {
    targets: data,
    /** "Nominate for Photo of the Trip", "Nominate for a prize", or null. */
    nominate: nominateLabel(data),
    evidence: canUseAsEvidence(data),
  };
}

/**
 * The sheet behind both actions: nominate (pick the category when there are several) or use as
 * evidence (category, then nominee). `mediaIds` sends several photos at once (select mode).
 */
export function TargetSheet({
  mode,
  target,
  mediaIds,
  onClose,
  onDone,
}: {
  /** null: closed. */
  mode: TargetMode | null;
  target: PrizeTarget | null;
  /** Select mode: every picked photo and video (the targets are asked for all of them). */
  mediaIds?: string[];
  onClose: () => void;
  onDone?: () => void;
}) {
  return (
    <Sheet
      open={mode !== null && target !== null}
      onClose={onClose}
      title={mode === 'evidence' ? 'Use as prize evidence' : 'Nominate for a prize'}
    >
      {mode && target ? (
        <TargetBody
          key={mode}
          mode={mode}
          target={target}
          mediaIds={mediaIds}
          onClose={onClose}
          onDone={onDone}
        />
      ) : null}
    </Sheet>
  );
}

function TargetBody({
  mode,
  target,
  mediaIds,
  onClose,
  onDone,
}: {
  mode: TargetMode;
  target: PrizeTarget;
  mediaIds?: string[];
  onClose: () => void;
  onDone?: () => void;
}) {
  const client = useQueryClient();
  const toast = useToast();
  const asked = targetsQuery(target, mediaIds);
  const targets = useQuery({
    queryKey: asked.key,
    queryFn: () => api.get<PrizeTargets>(`/api/prizes/targets?${asked.params}`),
  });
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const t = targets.data;
  const isMedia = 'mediaId' in target;
  const ids = isMedia ? (mediaIds?.length ? mediaIds : [target.mediaId]) : [];

  const finish = (text: string) => {
    if (isMedia) mediaChanged(client);
    toast(text);
    onDone?.();
    onClose();
  };

  const nominate = async (c: { categoryId: string; name: string }) => {
    setBusy(c.categoryId);
    setError(null);
    try {
      const view = await prizesApi.nominate(
        c.categoryId,
        'mediaId' in target
          ? { kind: 'media', mediaId: target.mediaId }
          : { kind: 'message', messageId: target.messageId },
      );
      categoryChanged(client, view);
      finish(`Nominated for ${c.name}`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const addEvidence = async (n: { id: string; title: string }) => {
    setBusy(n.id);
    setError(null);
    try {
      const view = await prizesApi.addEvidence(
        n.id,
        'mediaId' in target ? { mediaIds: ids } : { messageIds: [target.messageId] },
      );
      categoryChanged(client, view);
      finish(`Added as evidence for ${n.title}`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  if (!t) {
    return targets.isError ? (
      <FormError message={errorMessage(targets.error)} />
    ) : (
      <p className="pz-sheet-sub" role="status">
        Loading the categories…
      </p>
    );
  }

  if (mode === 'nominate') {
    const options = t.nominate;
    return (
      <div className="stack">
        <p className="pz-sheet-sub">
          {isMedia ? 'This photo or video' : 'This message'} goes on the ballot. Sends it to Prizes.
        </p>
        {nominateOptions(t).length ? (
          <div className="list" role="group" aria-label="Categories">
            {options.map((c) => (
              <RowButton
                key={c.categoryId}
                leading={
                  <span className="pz-emoji" aria-hidden="true">
                    {c.emoji}
                  </span>
                }
                title={c.name}
                sub={c.already ? 'Already nominated there' : undefined}
                disabled={c.already || busy !== null}
                onClick={() => void nominate(c)}
              />
            ))}
          </div>
        ) : (
          <p className="callout muted">Already nominated everywhere it can go.</p>
        )}
        <FormError message={error} />
        {t.tripId ? (
          <Link className="footnote" to={withTrip('/prizes', t.tripId)} onClick={onClose}>
            Open Prizes
          </Link>
        ) : null}
      </div>
    );
  }

  const cats = evidenceOptions(t);
  const chosen = cats.length === 1 ? cats[0]! : cats.find((c) => c.categoryId === categoryId);
  return (
    <div className="stack">
      <p className="pz-sheet-sub">
        {isMedia
          ? ids.length > 1
            ? `${ids.length} photos and videos, as evidence for one nominee.`
            : 'This photo or video, as evidence for a nominee.'
          : 'This message, as evidence for a nominee.'}
      </p>
      {!cats.length ? (
        <p className="callout muted">No nominee to add it to right now.</p>
      ) : !chosen ? (
        <div className="list" role="group" aria-label="Categories">
          {cats.map((c) => (
            <RowButton
              key={c.categoryId}
              leading={
                <span className="pz-emoji" aria-hidden="true">
                  {c.emoji}
                </span>
              }
              title={c.name}
              sub={c.nominees.length === 1 ? '1 nominee' : `${c.nominees.length} nominees`}
              chevron
              onClick={() => setCategoryId(c.categoryId)}
            />
          ))}
        </div>
      ) : (
        <>
          <div className="cluster pzx-chosen">
            <span className="pz-emoji" aria-hidden="true">
              {chosen.emoji}
            </span>
            <strong>{chosen.name}</strong>
            {cats.length > 1 ? (
              <button
                type="button"
                className="link-button footnote"
                onClick={() => setCategoryId(null)}
              >
                Change category
              </button>
            ) : null}
          </div>
          <div className="list" role="group" aria-label={`Nominees in ${chosen.name}`}>
            {chosen.nominees.map((n) => (
              <RowButton
                key={n.id}
                title={n.title}
                sub={n.already ? 'Already evidence here' : n.forText || undefined}
                disabled={n.already || busy !== null}
                onClick={() => void addEvidence(n)}
              />
            ))}
          </div>
        </>
      )}
      <FormError message={error} />
    </div>
  );
}

/**
 * The viewer's and the desktop panel's two buttons (Media-Viewer, Desktop-Media), with their
 * sheet. Others' photos for "Nominate"; any ready, unhidden photo for evidence.
 */
export function MediaPrizeButtons({
  item,
  variant,
}: {
  item: { id: string; tripId: string; status: string; hidden: boolean; deletedAt: number | null };
  variant: 'dark' | 'panel';
}) {
  const [mode, setMode] = useState<TargetMode | null>(null);
  const usable = item.status === 'ready' && !item.hidden && !item.deletedAt;
  const target = usable ? { mediaId: item.id } : null;
  const offer = usePrizeOffer(target, { tripId: item.tripId });
  if (!offer.nominate && !offer.evidence) return null;
  const btn = variant === 'dark' ? 'pzx-media-btn' : 'media-panel-btn';
  return (
    <>
      <div className={cx(variant === 'dark' ? 'pzx-media-row' : 'media-panel-actions')}>
        {offer.nominate ? (
          <button type="button" className={btn} onClick={() => setMode('nominate')}>
            <Trophy size={variant === 'dark' ? 20 : 18} aria-hidden="true" />
            <span>{offer.nominate}</span>
          </button>
        ) : null}
        {offer.evidence ? (
          <button type="button" className={btn} onClick={() => setMode('evidence')}>
            <Paperclip size={variant === 'dark' ? 20 : 18} aria-hidden="true" />
            <span>Use as prize evidence</span>
          </button>
        ) : null}
      </div>
      <TargetSheet mode={mode} target={target} onClose={() => setMode(null)} />
    </>
  );
}

/** Select mode's "Use as prize evidence" (Media-BestOf): up to 20 at once, for one nominee. */
export function SelectPrizeButton({
  tripId,
  ids,
  onDone,
}: {
  tripId: string;
  ids: string[];
  onDone?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const first = ids[0];
  // The button shows while voting is open (so it doesn't jump as tiles are picked); with no
  // nominee to add to, its sheet says so.
  const view = usePrizes(tripId);
  const voting = view.data?.phase === 'voting' && view.data.can.nominate;
  if (!voting) return null;
  const tooMany = ids.length > EVIDENCE_BATCH_MAX;
  return (
    <>
      <button
        type="button"
        className="media-selectbar-btn"
        disabled={!ids.length || tooMany}
        title={tooMany ? `Up to ${EVIDENCE_BATCH_MAX} at once as prize evidence` : undefined}
        onClick={() => setOpen(true)}
      >
        <Paperclip size={18} aria-hidden="true" />
        Use as prize evidence
      </button>
      <TargetSheet
        mode={open ? 'evidence' : null}
        target={first ? { mediaId: first } : null}
        mediaIds={ids}
        onClose={() => setOpen(false)}
        onDone={onDone}
      />
    </>
  );
}
