// Drag and drop photos and videos anywhere inside it to add them to the upload queue for `trip`
// (desktop; design/briefs/MEDIA-BUILD.md). Shows "Drop to upload to <trip>" while dragging, then
// "5 added to the upload queue for <trip> · Change trip": the dropped files wait a few seconds
// before starting, so Change trip can still move them. Drags without files are left alone.

import { useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { CloudUpload, X } from 'lucide-react';
import {
  MEDIA_HOLD_MAX_MS,
  useMediaQueue,
  refusedNote,
  type BatchDetails,
} from '../../lib/mediaQueue';
import { cx } from '../../components/ui';
import { plural, tripLabel } from '../../lib/format';
import { useToast } from '../../session';
import { UploadTripSheet, type UploadTrip } from './uploadParts';

/** Dropped files wait this long before they start, while "Change trip" shows. */
export const DROP_HOLD_MS = 10_000;
/** While the trip list is open they wait (up to this long), so the choice still reaches them. */
const CHOOSING_HOLD_MS = MEDIA_HOLD_MAX_MS;

const hasFiles = (e: DragEvent) => [...e.dataTransfer.types].includes('Files');

interface Dropped {
  ids: string[];
  trip: UploadTrip;
  refused: string;
}

export function MediaDropZone({
  trip,
  className,
  children,
  overlay = 'screen',
  details,
}: {
  /** The trip files go to (null: no trip, dropping does nothing). */
  trip: UploadTrip | null;
  className?: string;
  children: ReactNode;
  /** Where "Drop to upload" shows: over the whole window (a screen), or over this box (a card). */
  overlay?: 'screen' | 'box';
  /** "Add details to all" for files dropped here (the Upload screen's). */
  details?: BatchDetails;
}) {
  const queue = useMediaQueue();
  const toast = useToast();
  const [over, setOver] = useState(false);
  const depth = useRef(0);
  const [dropped, setDropped] = useState<Dropped | null>(null);
  const [choosing, setChoosing] = useState(false);

  // The note goes once the files have started (unless a trip is being picked).
  useEffect(() => {
    if (!dropped || choosing) return;
    const t = window.setTimeout(() => setDropped(null), DROP_HOLD_MS);
    return () => window.clearTimeout(t);
  }, [dropped, choosing]);

  if (!trip) return <div className={className}>{children}</div>;

  const enter = (e: DragEvent) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth.current++;
    setOver(true);
  };
  const leave = (e: DragEvent) => {
    if (!hasFiles(e)) return;
    depth.current = Math.max(0, depth.current - 1);
    if (!depth.current) setOver(false);
  };
  const drop = (e: DragEvent) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth.current = 0;
    setOver(false);
    const files = [...e.dataTransfer.files];
    if (!files.length) return;
    const r = queue.add(files, trip, details, { holdMs: DROP_HOLD_MS });
    const refused = r.refused.length
      ? refusedNote(files.filter((f) => r.refused.includes(f.name)))
      : r.ids.length
        ? ''
        : files.length === 1
          ? 'That one’s already in the upload queue.'
          : 'Those are already in the upload queue.';
    setDropped({ ids: r.ids, trip, refused });
  };

  // Over the whole window, it goes on <body> so no card or grid can cover it.
  const dropOverlay = (
    <div className={cx('drop-overlay', overlay === 'box' && 'drop-overlay-box')}>
      <div className="drop-overlay-card">
        <CloudUpload size={32} aria-hidden="true" />
        <p>
          Drop to upload to <strong>{tripLabel(trip)}</strong>
        </p>
        <p className="drop-overlay-sub">
          Full quality · location removed · you can change the trip after dropping
        </p>
      </div>
    </div>
  );

  return (
    <div
      // Not chat.css's .drop-zone (the chat's own overlay, which takes no clicks).
      className={cx('media-drop', overlay === 'box' && 'media-drop-box', className)}
      onDragEnter={enter}
      onDragOver={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
      }}
      onDragLeave={leave}
      onDrop={drop}
    >
      {children}
      {over ? (overlay === 'box' ? dropOverlay : createPortal(dropOverlay, document.body)) : null}
      {dropped
        ? createPortal(
            <div className="drop-note" role="status">
              <p>
                {dropped.ids.length ? (
                  <>
                    {dropped.ids.length} added to the upload queue for{' '}
                    <strong>{tripLabel(dropped.trip)}</strong>
                  </>
                ) : null}
                {dropped.ids.length && dropped.refused ? ' · ' : null}
                {dropped.refused}
              </p>
              {dropped.ids.length ? (
                <button
                  type="button"
                  className="drop-note-button"
                  onClick={() => {
                    queue.hold(dropped.ids, CHOOSING_HOLD_MS);
                    setChoosing(true);
                  }}
                >
                  Change trip
                </button>
              ) : null}
              <button
                type="button"
                className="drop-note-button"
                onClick={() => setDropped(null)}
                aria-label="Close"
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>,
            document.body,
          )
        : null}
      <UploadTripSheet
        open={choosing}
        onClose={() => {
          setChoosing(false);
          // Back to the usual few seconds (the note shows them again).
          if (dropped) queue.hold(dropped.ids, DROP_HOLD_MS);
        }}
        currentId={dropped?.trip.id ?? trip.id}
        title="Upload these to"
        onPick={(t) => {
          setChoosing(false);
          if (!dropped) return;
          const moved = queue.moveTo(dropped.ids, t);
          const stayed = dropped.ids.length - moved.length;
          if (stayed) {
            toast(
              `${plural(stayed, 'file')} had already started, so ${stayed === 1 ? 'it goes' : 'they go'} to ${tripLabel(dropped.trip)}.`,
            );
          }
          queue.hold(moved, DROP_HOLD_MS);
          setDropped(moved.length ? { ...dropped, ids: moved, trip: t } : null);
        }}
      />
    </div>
  );
}
