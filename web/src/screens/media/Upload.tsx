// The Upload screen: pick or drop photos and videos, stage them to add batch or per-item details
// (caption, tagged people, hashtags) or change the trip, then upload into the queue
// (lib/mediaQueue.ts). The queue runs from App on any screen; this shows it while items are in it.

import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import {
  MEDIA_ACCEPT,
  checkCaption,
  mediaKindOf,
  type HomeData,
  type MediaTimeline,
} from '@dg/shared/client';
import {
  ArrowUp,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Film,
  Image as ImageIcon,
  Info,
  Plus,
  Smartphone,
  Tag,
  Upload as UploadIcon,
  Video,
  X,
} from 'lucide-react';
import { errorMessage, isApiError } from '../../api/client';
import { useMediaTimeline } from '../../api/media';
import { keys } from '../../api/queries';
import { Banner, Button, ButtonLink, NavBar, Spinner, cx } from '../../components/ui';
import { tripLabel } from '../../lib/format';
import {
  NO_DETAILS,
  fileMatches,
  refusalOf,
  refusedNote,
  useMediaQueue,
  type BatchDetails,
  type MediaQueue,
  type QueueEntry,
} from '../../lib/mediaQueue';
import { newClientId } from '../../lib/outbox';
import { isIOS } from '../../lib/platform';
import { readSaved } from '../../lib/saved';
import { useMe, useToast } from '../../session';
import { MediaDropZone } from './DropZone';
import { offlineTimeline } from './uploadOffline';
import {
  DetailsCard,
  DetailsFields,
  ProgressBar,
  UploadTripSheet,
  type UploadTrip,
} from './uploadParts';
import {
  applyBatchChange,
  clearDroppedFiles,
  cloneDetails,
  peekDroppedFiles,
  uploadButtonLabel,
  type StagedItem,
} from './uploadStage';
import {
  duplicatesNote,
  fileSize,
  fileTime,
  itemDetailsSummary,
  queueHeading,
  statusLine,
  type StatusTone,
} from './uploadText';

/** Details as they go to the queue (a caption that doesn't pass the check stays out). */
function usable(d: BatchDetails): BatchDetails {
  const c = checkCaption(d.caption);
  return { caption: c.ok ? c.value : '', tags: [...d.tags], hashtags: [...d.hashtags] };
}

/** Adds picked files to the queue and says what wasn't taken. */
export function useAddFiles() {
  const toast = useToast();
  return (
    queue: MediaQueue,
    files: File[],
    trip: UploadTrip,
    details?: BatchDetails | readonly BatchDetails[],
  ) => {
    const clean = details
      ? Array.isArray(details)
        ? details.map(usable)
        : usable(details as BatchDetails)
      : undefined;
    const r = queue.add(files, trip, clean);
    if (r.refused.length) {
      toast(refusedNote(files.filter((f) => r.refused.includes(f.name))));
    } else if (!r.ids.length && files.length) {
      toast(files.length === 1 ? 'That one’s already in the queue.' : 'Those are already queued.');
    }
    return r;
  };
}

function Thumb({
  previewUrl,
  kind,
  dim,
}: {
  previewUrl: string | null;
  kind: 'photo' | 'video';
  dim?: boolean;
}) {
  const [broken, setBroken] = useState(false);
  if (previewUrl && !broken) {
    return (
      <img
        className={cx('upload-thumb', dim && 'upload-thumb-dim')}
        src={previewUrl}
        alt=""
        loading="lazy"
        decoding="async"
        onError={() => setBroken(true)}
      />
    );
  }
  const Icon = kind === 'video' ? Film : ImageIcon;
  return (
    <span className={cx('upload-thumb upload-thumb-icon', dim && 'upload-thumb-dim')}>
      <Icon size={18} aria-hidden="true" />
    </span>
  );
}

const TONE_ICON: Record<StatusTone, typeof Check> = {
  done: Check,
  active: ArrowUp,
  muted: Clock,
  danger: Info,
};

/** Picks a file again for an entry that lost it after a restart. */
function RepickButton({ entry, queue }: { entry: QueueEntry; queue: MediaQueue }) {
  const input = useRef<HTMLInputElement>(null);
  const toast = useToast();
  return (
    <>
      <Button
        variant="secondary"
        small
        onClick={() => input.current?.click()}
        aria-label={`Pick ${entry.name} again`}
      >
        Pick again
      </Button>
      <input
        ref={input}
        type="file"
        accept={MEDIA_ACCEPT}
        hidden
        aria-label={`The file for ${entry.name}`}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (!file) return;
          if (fileMatches(entry, file)) queue.repick(entry.id, file);
          else toast(`That isn’t ${entry.name}. Pick the same file to finish.`);
        }}
      />
    </>
  );
}

function QueueRow({
  entry,
  all,
  queue,
  tripId,
}: {
  entry: QueueEntry;
  all: readonly QueueEntry[];
  queue: MediaQueue;
  tripId: string;
}) {
  const status = statusLine(entry, all);
  const Icon =
    entry.status === 'waiting' && entry.kind === 'video' && status.text.startsWith('Video')
      ? Video
      : TONE_ICON[status.tone];
  return (
    <li className="upload-row">
      <Thumb previewUrl={entry.previewUrl} kind={entry.kind} />
      <div className="upload-row-main">
        <div className="upload-row-top">
          <span className="upload-row-when">
            <span className="visually-hidden">{entry.name}, </span>
            {fileTime(entry.lastModified || entry.addedAt)}
          </span>
          <span className="upload-row-size">{fileSize(entry.size)}</span>
        </div>
        {entry.status === 'uploading' ? (
          <span className="upload-status-line">
            <span className={cx('upload-status', 'upload-status-active')}>
              <ArrowUp size={14} aria-hidden="true" />
              {status.text}
            </span>
            <ProgressBar value={entry.progress} label={`Upload progress for ${entry.name}`} />
          </span>
        ) : (
          <span className={cx('upload-status', `upload-status-${status.tone}`)}>
            <Icon size={14} aria-hidden="true" />
            {status.text}
          </span>
        )}
        {entry.tripId !== tripId ? (
          <span className="footnote muted">To {entry.tripName}</span>
        ) : null}
        {entry.status === 'failed' || entry.status === 'needs-file' ? (
          <span className="upload-row-actions">
            {entry.status === 'failed' ? (
              <Button
                variant="secondary"
                small
                onClick={() => queue.retry(entry.id)}
                aria-label={`Retry ${entry.name}`}
              >
                Retry
              </Button>
            ) : (
              <RepickButton entry={entry} queue={queue} />
            )}
            <Button
              variant="plain"
              small
              onClick={() => queue.remove(entry.id)}
              aria-label={`Remove ${entry.name}`}
            >
              Remove
            </Button>
          </span>
        ) : null}
      </div>
    </li>
  );
}

/** The queue: only shown when there are files waiting, uploading, finished or failed. */
export function QueueList({ queue, tripId }: { queue: MediaQueue; tripId: string }) {
  const entries = queue.entries;
  if (!entries.length) return null;
  const dups = entries.filter((e) => e.status === 'duplicate');
  const rows = entries.filter((e) => e.status !== 'duplicate');
  // Uploaded first (as they went), then the one going, then the rest in queue order.
  const order = (e: QueueEntry) => (e.status === 'done' ? 0 : 1);
  const sorted = [...rows].sort((a, b) => order(a) - order(b));
  const finished = entries.some((e) => e.status === 'done' || e.status === 'duplicate');
  const note = dups.length ? duplicatesNote(dups) : null;
  return (
    <section className="upload-card upload-queue" aria-labelledby="upload-queue-h">
      <div className="upload-queue-head">
        <h2 id="upload-queue-h">{queueHeading(entries, queue.waiting)}</h2>
      </div>
      <ul className="upload-rows">
        {sorted.map((e) => (
          <QueueRow key={e.id} entry={e} all={entries} queue={queue} tripId={tripId} />
        ))}
        {note ? (
          <li className="upload-row">
            <Thumb previewUrl={dups[0]!.previewUrl} kind={dups[0]!.kind} dim />
            <div className="upload-row-main">
              <span className="upload-row-when upload-dup-title">
                <Copy size={15} aria-hidden="true" className="muted" />
                {note.title}
              </span>
              <span className="footnote muted">{note.sub}</span>
            </div>
          </li>
        ) : null}
      </ul>
      {finished ? (
        <div className="upload-queue-foot">
          <Button variant="plain" small onClick={queue.clearFinished}>
            Clear finished
          </Button>
        </div>
      ) : null}
    </section>
  );
}

/** One staged photo or video waiting to be uploaded, with expandable per-item details. */
function StagedRow({
  item,
  timeline,
  nameOf,
  open,
  onToggle,
  onChange,
  onRemove,
}: {
  item: StagedItem;
  timeline: MediaTimeline;
  nameOf: (id: string) => string;
  open: boolean;
  onToggle: () => void;
  onChange: (next: BatchDetails) => void;
  onRemove: () => void;
}) {
  const summary = itemDetailsSummary(item.details, nameOf);
  const hasError = !checkCaption(item.details.caption).ok;
  return (
    <li className="upload-stage-row">
      <div className="upload-stage-row-top">
        <Thumb previewUrl={item.previewUrl} kind={item.kind} />
        <div className="upload-row-main">
          <div className="upload-row-top">
            <span className="upload-stage-name">{item.file.name}</span>
            <span className="upload-row-size">{fileSize(item.file.size)}</span>
          </div>
          {summary ? (
            <span className={cx('upload-stage-summary', hasError && 'upload-status-danger')}>
              {summary}
            </span>
          ) : (
            <span className="upload-row-size">
              {item.file.lastModified ? fileTime(item.file.lastModified) : 'No details yet'}
            </span>
          )}
        </div>
        <div className="upload-stage-row-btns">
          <button
            type="button"
            className={cx('upload-stage-detail-btn', (open || summary) && 'is-active')}
            aria-expanded={open}
            aria-label={`${open ? 'Hide' : 'Edit'} details for ${item.file.name}`}
            onClick={onToggle}
          >
            <Tag size={14} aria-hidden="true" />
            <span>{open ? 'Done' : summary ? 'Edit' : 'Details'}</span>
            {open ? (
              <ChevronUp size={14} aria-hidden="true" />
            ) : (
              <ChevronDown size={14} aria-hidden="true" />
            )}
          </button>
          <button
            type="button"
            className="upload-stage-remove"
            aria-label={`Remove ${item.file.name}`}
            onClick={onRemove}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      </div>
      {open ? (
        <DetailsFields
          timeline={timeline}
          details={item.details}
          onChange={onChange}
          captionLabel={`Caption for ${item.file.name}`}
          captionPlaceholder="Add a caption"
          tagLegend={`People to tag in ${item.file.name}`}
          className="upload-stage-item-details"
        />
      ) : null}
    </li>
  );
}

/** The iPhone hint under the queue (only shown on iPhones and iPads). */
export function UploadNotes() {
  if (!isIOS()) return null;
  return (
    <div className="upload-notes">
      <p role="note" className="upload-ios-note">
        <Smartphone size={16} aria-hidden="true" />
        <span>
          <strong>iPhone:</strong> keep the app open while uploading.
        </span>
      </p>
    </div>
  );
}

function UploadPage({
  timeline,
  offline = false,
  switching = false,
  onTrip,
}: {
  timeline: MediaTimeline;
  /** No signal: a stand-in for the current trip (uploads go once signal is back). */
  offline?: boolean;
  /** Another trip is loading after "Change trip": keep staged files mounted and wait to upload. */
  switching?: boolean;
  onTrip: (id: string) => void;
}) {
  const trip = {
    id: timeline.trip.id,
    name: timeline.trip.name,
    startDate: timeline.trip.startDate,
  };
  const me = useMe();
  const toast = useToast();
  const queue = useMediaQueue();
  const addFiles = useAddFiles();
  const picker = useRef<HTMLInputElement>(null);
  const [choosing, setChoosing] = useState(false);

  const [staged, setStaged] = useState<StagedItem[]>(() => {
    if (!timeline.canUpload) return [];
    const dropped = peekDroppedFiles();
    const initial: StagedItem[] = [];
    for (const f of dropped) {
      if (refusalOf(f)) continue;
      const dup = initial.some(
        (s) =>
          s.file.name === f.name &&
          s.file.size === f.size &&
          s.file.lastModified === f.lastModified,
      );
      if (dup) continue;
      const kind = mediaKindOf(f)!;
      const previewUrl =
        kind === 'photo' && typeof URL.createObjectURL === 'function'
          ? URL.createObjectURL(f)
          : null;
      initial.push({
        id: newClientId(),
        file: f,
        kind,
        previewUrl,
        details: cloneDetails(NO_DETAILS),
      });
    }
    return initial;
  });
  const [batchDetails, setBatchDetails] = useState<BatchDetails>(NO_DETAILS);
  const [batchOpen, setBatchOpen] = useState(false);
  const [batchShownPeople, setBatchShownPeople] = useState<string[]>([]);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());

  const previewsRef = useRef<string[]>([]);
  useEffect(() => {
    previewsRef.current = staged.map((s) => s.previewUrl).filter((u): u is string => u !== null);
  }, [staged]);

  // Clear any drop handoff once mounted, and revoke preview URLs when leaving the screen.
  useEffect(() => {
    clearDroppedFiles();
    return () => {
      for (const u of previewsRef.current) URL.revokeObjectURL(u);
    };
  }, []);

  const stageFiles = (files: File[]) => {
    if (!files.length) return;
    const refused: File[] = [];
    const accepted: File[] = [];
    for (const f of files) {
      if (refusalOf(f)) refused.push(f);
      else accepted.push(f);
    }
    if (refused.length) toast(refusedNote(refused));
    if (!accepted.length) return;

    const fresh: StagedItem[] = [];
    for (const f of accepted) {
      const dup = [...staged, ...fresh].some(
        (s) =>
          s.file.name === f.name &&
          s.file.size === f.size &&
          s.file.lastModified === f.lastModified,
      );
      if (dup) continue;
      const kind = mediaKindOf(f)!;
      const previewUrl =
        kind === 'photo' && typeof URL.createObjectURL === 'function'
          ? URL.createObjectURL(f)
          : null;
      fresh.push({
        id: newClientId(),
        file: f,
        kind,
        previewUrl,
        details: cloneDetails(batchDetails),
      });
    }
    if (!fresh.length) {
      if (!refused.length) {
        toast(
          accepted.length === 1
            ? 'That one’s already ready to upload.'
            : 'Those are already ready to upload.',
        );
      }
      return;
    }
    setStaged((prev) => [...prev, ...fresh]);
  };

  const resetStage = () => {
    for (const s of staged) {
      if (s.previewUrl) URL.revokeObjectURL(s.previewUrl);
    }
    setStaged([]);
    setBatchDetails(NO_DETAILS);
    setBatchOpen(false);
    setBatchShownPeople([]);
    setExpanded(new Set());
  };

  const removeStaged = (id: string) => {
    const target = staged.find((s) => s.id === id);
    if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
    const remaining = staged.filter((s) => s.id !== id);
    setStaged(remaining);
    setExpanded((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
    if (!remaining.length) {
      setBatchDetails(NO_DETAILS);
      setBatchOpen(false);
      setBatchShownPeople([]);
    }
  };

  const onBatchChange = (next: BatchDetails) => {
    const prev = batchDetails;
    setBatchDetails(next);
    setStaged((items) => applyBatchChange(items, prev, next));
  };

  const updateItemDetails = (id: string, next: BatchDetails) => {
    setStaged((items) => items.map((item) => (item.id === id ? { ...item, details: next } : item)));
  };

  const toggleExpanded = (id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const startUpload = () => {
    if (!staged.length) return;
    const invalid = staged.find((s) => !checkCaption(s.details.caption).ok);
    if (invalid) {
      const check = checkCaption(invalid.details.caption);
      setExpanded((prev) => new Set(prev).add(invalid.id));
      if (!check.ok) toast(check.error);
      return;
    }
    addFiles(
      queue,
      staged.map((s) => s.file),
      trip,
      staged.map((s) => s.details),
    );
    resetStage();
  };

  const nameOf = useMemo(() => {
    const people = new Map(timeline.taggable.map((p) => [p.id, p]));
    people.set(me.id, people.get(me.id) ?? me);
    return (id: string) => (id === me.id ? 'You' : (people.get(id)?.nickname ?? 'Someone'));
  }, [timeline.taggable, me]);

  return (
    <MediaDropZone
      trip={timeline.canUpload ? trip : null}
      onFiles={timeline.canUpload ? stageFiles : undefined}
      className="page upload-page"
    >
      <NavBar
        back={{ to: `/media?trip=${encodeURIComponent(trip.id)}`, label: 'Media' }}
        title="Upload"
      />
      <div className="upload-intro">
        <p className="upload-to">
          Uploading to <strong>{tripLabel(trip)}</strong>{' '}
          {timeline.trips.length > 1 ? (
            <button type="button" className="link-button" onClick={() => setChoosing(true)}>
              Change trip
            </button>
          ) : null}
        </p>
      </div>
      {offline ? (
        <Banner tone="info" title="No signal right now">
          Pick photos and videos anyway: they upload once there’s signal.
        </Banner>
      ) : null}
      {timeline.canUpload ? (
        <>
          <input
            ref={picker}
            type="file"
            accept={MEDIA_ACCEPT}
            multiple
            hidden
            aria-label="Choose photos and videos"
            onChange={(e) => {
              const files = [...(e.target.files ?? [])];
              e.target.value = '';
              if (files.length) stageFiles(files);
            }}
          />
          {staged.length ? (
            <section className="upload-card upload-stage" aria-labelledby="upload-stage-h">
              <div className="upload-stage-head">
                <h2 id="upload-stage-h">
                  {staged.length === 1 ? '1 ready to upload' : `${staged.length} ready to upload`}
                </h2>
                <div className="upload-stage-head-actions">
                  <Button
                    variant="plain"
                    small
                    icon={<Plus size={16} aria-hidden="true" />}
                    onClick={() => picker.current?.click()}
                  >
                    Add more
                  </Button>
                  <Button variant="plain" small onClick={resetStage}>
                    Clear
                  </Button>
                </div>
              </div>
              {staged.length > 1 ? (
                <DetailsCard
                  timeline={timeline}
                  details={batchDetails}
                  count={staged.length}
                  open={batchOpen}
                  onOpenChange={setBatchOpen}
                  shownPeople={batchShownPeople}
                  onShownPeople={setBatchShownPeople}
                  onChange={onBatchChange}
                />
              ) : null}
              <ul className="upload-rows">
                {staged.map((item) => (
                  <StagedRow
                    key={item.id}
                    item={item}
                    timeline={timeline}
                    nameOf={nameOf}
                    open={expanded.has(item.id)}
                    onToggle={() => toggleExpanded(item.id)}
                    onChange={(next) => updateItemDetails(item.id, next)}
                    onRemove={() => removeStaged(item.id)}
                  />
                ))}
              </ul>
              <div className="upload-stage-foot">
                <Button
                  variant="primary"
                  disabled={switching}
                  icon={<UploadIcon size={18} aria-hidden="true" />}
                  onClick={startUpload}
                >
                  {uploadButtonLabel(staged)}
                </Button>
              </div>
            </section>
          ) : (
            <Button
              variant="primary"
              icon={<UploadIcon size={18} aria-hidden="true" />}
              onClick={() => picker.current?.click()}
            >
              Choose photos & videos
            </Button>
          )}
        </>
      ) : (
        <Banner tone="info" title="You can’t add to this trip’s Media">
          Pick another trip to upload to.
        </Banner>
      )}
      <QueueList queue={queue} tripId={trip.id} />
      <UploadNotes />
      <UploadTripSheet
        open={choosing}
        onClose={() => setChoosing(false)}
        currentId={trip.id}
        onPick={(t) => {
          setChoosing(false);
          onTrip(t.id);
        }}
      />
    </MediaDropZone>
  );
}

export function MediaUpload() {
  const [params, setParams] = useSearchParams();
  const tripId = params.get('trip') ?? undefined;
  const timeline = useMediaTimeline(tripId, { keepPrevious: true });
  const queue = useMediaQueue();
  const client = useQueryClient();
  // No signal: files can still be queued for the current trip, from what Home last knew.
  const noSignal =
    !timeline.data && (timeline.fetchStatus === 'paused' || isApiError(timeline.error, 'network'));
  const shown =
    timeline.data ??
    (noSignal
      ? offlineTimeline(
          client.getQueryData<HomeData>(keys.home) ?? readSaved<HomeData>('home')?.data,
          tripId,
        )
      : null);
  if (shown) {
    return (
      <UploadPage
        timeline={shown}
        offline={!timeline.data}
        switching={timeline.isPlaceholderData}
        onTrip={(id) => setParams({ trip: id }, { replace: true })}
      />
    );
  }
  return (
    <div className="page upload-page">
      <NavBar back={{ to: '/media', label: 'Media' }} title="Upload" />
      {timeline.isPending && !noSignal ? (
        <Spinner label="Loading" />
      ) : (
        <>
          <Banner tone="info" title="Upload isn’t loading">
            {noSignal
              ? 'No signal right now. Open Upload again once there is.'
              : errorMessage(timeline.error)}
          </Banner>
          {tripId && isApiError(timeline.error) && timeline.error.status === 404 ? (
            <ButtonLink to="/media/upload" variant="secondary">
              Upload to the current trip
            </ButtonLink>
          ) : null}
          {/* Files already queued (for a trip that's gone, say) can still be retried or removed. */}
          <QueueList queue={queue} tripId={tripId ?? ''} />
        </>
      )}
    </div>
  );
}
