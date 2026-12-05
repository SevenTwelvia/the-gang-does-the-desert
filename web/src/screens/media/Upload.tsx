// The Upload screen (Media-Upload mockup): pick photos and videos, the trip they go to, "Add
// details to all", and the queue's progress (lib/mediaQueue.ts). The queue runs from App on any
// screen; this shows it.

import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { MEDIA_ACCEPT, checkCaption, type MediaTimeline } from '@dg/shared/client';
import {
  ArrowUp,
  Check,
  Clock,
  Copy,
  Film,
  Image as ImageIcon,
  Info,
  Pause,
  Smartphone,
  Upload as UploadIcon,
  Video,
} from 'lucide-react';
import { errorMessage } from '../../api/client';
import { useMediaTimeline } from '../../api/media';
import { Banner, Button, NavBar, Spinner, cx } from '../../components/ui';
import { useDebounced } from '../../lib/hooks';
import {
  NO_DETAILS,
  fileMatches,
  mediaQueueNow,
  refusedNote,
  useMediaQueue,
  type BatchDetails,
  type MediaQueue,
  type QueueEntry,
} from '../../lib/mediaQueue';
import { isIOS } from '../../lib/platform';
import { useToast } from '../../session';
import { DetailsCard, ProgressBar, UploadTripSheet, type UploadTrip } from './uploadParts';
import {
  duplicatesNote,
  fileSize,
  fileTime,
  queueHeading,
  statusLine,
  type StatusTone,
} from './uploadText';

/** Details typed for a trip, kept while the app is open (going back to Media and returning). */
const kept = new Map<string, { details: BatchDetails; shown: string[] }>();

/** Not saved yet, so "Add details to all" still reaches it. */
const takesDetails = (e: QueueEntry) =>
  e.status !== 'done' && e.status !== 'duplicate' && e.status !== 'saving';

/** Details as they go to the queue (a caption that doesn't pass the check stays out). */
function usable(d: BatchDetails): BatchDetails {
  const c = checkCaption(d.caption);
  return { ...d, caption: c.ok ? c.value : '' };
}

/** Adds picked files to the queue and says what wasn't taken. */
export function useAddFiles() {
  const toast = useToast();
  return (queue: MediaQueue, files: File[], trip: UploadTrip, details?: BatchDetails) => {
    const r = queue.add(files, trip, details ? usable(details) : undefined);
    if (r.refused.length) {
      toast(refusedNote(files.filter((f) => r.refused.includes(f.name))));
    } else if (!r.ids.length && files.length) {
      toast(files.length === 1 ? 'That one’s already in the queue.' : 'Those are already queued.');
    }
    return r;
  };
}

function Thumb({ entry, dim }: { entry: QueueEntry; dim?: boolean }) {
  const [broken, setBroken] = useState(false);
  if (entry.previewUrl && !broken) {
    return (
      <img
        className={cx('upload-thumb', dim && 'upload-thumb-dim')}
        src={entry.previewUrl}
        alt=""
        loading="lazy"
        decoding="async"
        onError={() => setBroken(true)}
      />
    );
  }
  const Icon = entry.kind === 'video' ? Film : ImageIcon;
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
      <Button variant="secondary" small onClick={() => input.current?.click()}>
        Pick again
      </Button>
      <input
        ref={input}
        type="file"
        accept={MEDIA_ACCEPT}
        hidden
        aria-label={`Pick ${entry.name} again`}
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
      <Thumb entry={entry} />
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
              <Button variant="secondary" small onClick={() => queue.retry(entry.id)}>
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

/** The queue (Media-Upload mockup): every file still to go, the ones done, and duplicates skipped. */
export function QueueList({ queue, tripId }: { queue: MediaQueue; tripId: string }) {
  const entries = queue.entries;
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
        <span className="footnote muted">Photos first, then videos</span>
      </div>
      {entries.length ? (
        <ul className="upload-rows">
          {sorted.map((e) => (
            <QueueRow key={e.id} entry={e} all={entries} queue={queue} tripId={tripId} />
          ))}
          {note ? (
            <li className="upload-row">
              <Thumb entry={dups[0]!} dim />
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
      ) : (
        <p className="callout muted upload-empty">
          Pick photos and videos to start. They upload one at a time, at full quality.
        </p>
      )}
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

/** The hints under the queue (the iPhone one only on iPhones and iPads). */
export function UploadNotes() {
  return (
    <div className="upload-notes">
      {isIOS() ? (
        <p role="note" className="upload-ios-note">
          <Smartphone size={16} aria-hidden="true" />
          <span>
            <strong>iPhone:</strong> keep the app open while uploading.
          </span>
        </p>
      ) : null}
      <p>
        <Pause size={14} aria-hidden="true" />
        Lose signal? Uploads pick up where they left off.
      </p>
      <p>
        <Info size={14} aria-hidden="true" />
        Up to about 10 GB per file, no limit per person.
      </p>
      <p>
        <Film size={14} aria-hidden="true" />
        Camera and drone video work too. No RAW files.
      </p>
    </div>
  );
}

function UploadPage({
  timeline,
  onTrip,
}: {
  timeline: MediaTimeline;
  onTrip: (id: string) => void;
}) {
  const trip = { id: timeline.trip.id, name: timeline.trip.name };
  const queue = useMediaQueue();
  const addFiles = useAddFiles();
  const picker = useRef<HTMLInputElement>(null);
  const [choosing, setChoosing] = useState(false);
  const saved = kept.get(trip.id);
  const [details, setDetails] = useState<BatchDetails>(saved?.details ?? NO_DETAILS);
  const [shown, setShown] = useState<string[]>(saved?.shown ?? []);
  const touched = useRef(false);
  const batch = queue.entries.filter((e) => e.tripId === trip.id && takesDetails(e));
  const settled = useDebounced(details, 300);

  useEffect(() => {
    kept.set(trip.id, { details, shown });
  }, [trip.id, details, shown]);

  // New details reach every file of this trip not saved yet (typing settles first).
  useEffect(() => {
    if (!touched.current) return;
    const q = mediaQueueNow();
    const ids = q.entries.filter((e) => e.tripId === trip.id && takesDetails(e)).map((e) => e.id);
    if (ids.length) q.setDetails(ids, usable(settled));
  }, [settled, trip.id]);

  return (
    <div className="page upload-page">
      <NavBar
        back={{ to: `/media?trip=${encodeURIComponent(trip.id)}`, label: 'Media' }}
        title="Upload"
      />
      <div className="upload-intro">
        <p className="upload-to">
          Uploading to <strong>{trip.name}</strong>{' '}
          {timeline.trips.length > 1 ? (
            <button type="button" className="link-button" onClick={() => setChoosing(true)}>
              Change trip
            </button>
          ) : null}
        </p>
        <p className="footnote muted">Full quality · originals are kept</p>
      </div>
      {timeline.canUpload ? (
        <>
          <Button
            variant="primary"
            icon={<UploadIcon size={18} aria-hidden="true" />}
            onClick={() => picker.current?.click()}
          >
            Choose photos & videos
          </Button>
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
              if (files.length) addFiles(queue, files, trip, details);
            }}
          />
          <DetailsCard
            timeline={timeline}
            details={details}
            count={batch.length}
            shownPeople={shown}
            onShownPeople={setShown}
            onChange={(next) => {
              touched.current = true;
              setDetails(next);
            }}
          />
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
    </div>
  );
}

export function MediaUpload() {
  const [params, setParams] = useSearchParams();
  const tripId = params.get('trip') ?? undefined;
  const timeline = useMediaTimeline(tripId);
  if (timeline.data) {
    return (
      <UploadPage
        key={timeline.data.trip.id}
        timeline={timeline.data}
        onTrip={(id) => setParams({ trip: id }, { replace: true })}
      />
    );
  }
  return (
    <div className="page upload-page">
      <NavBar back={{ to: '/media', label: 'Media' }} title="Upload" />
      {timeline.isPending ? (
        <Spinner label="Loading" />
      ) : (
        <Banner tone="info" title="Upload isn’t loading">
          {errorMessage(timeline.error)}
        </Banner>
      )}
    </div>
  );
}
