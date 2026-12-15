// Drag and drop photos and videos anywhere inside it (desktop). On the Upload screen, `onFiles`
// stages the dropped files directly; on Media, valid files are handed off and the app navigates
// to Upload so the user can add batch or per-item details (or change the trip) before uploading.
// Drags without files are left alone.

import { useRef, useState, type DragEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router';
import { CloudUpload } from 'lucide-react';
import { cx } from '../../components/ui';
import { tripLabel } from '../../lib/format';
import { refusalOf, refusedNote } from '../../lib/mediaQueue';
import { useToast } from '../../session';
import type { UploadTrip } from './uploadParts';
import { handoffDroppedFiles } from './uploadStage';

const hasFiles = (e: DragEvent) => [...e.dataTransfer.types].includes('Files');

export function MediaDropZone({
  trip,
  className,
  children,
  overlay = 'screen',
  onFiles,
}: {
  /** The trip files go to (null: no trip, dropping does nothing). */
  trip: UploadTrip | null;
  className?: string;
  children: ReactNode;
  /** Where "Drop to upload" shows: over the whole window (a screen), or over this box (a card). */
  overlay?: 'screen' | 'box';
  /** Called directly when already on the Upload screen; otherwise navigates to Upload with files staged. */
  onFiles?: (files: File[]) => void;
}) {
  const navigate = useNavigate();
  const toast = useToast();
  const [over, setOver] = useState(false);
  const depth = useRef(0);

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
    if (onFiles) {
      onFiles(files);
      return;
    }
    const refused = files.filter((f) => refusalOf(f));
    const accepted = files.filter((f) => !refusalOf(f));
    if (refused.length) toast(refusedNote(refused));
    if (!accepted.length) return;
    handoffDroppedFiles(accepted);
    void navigate(`/media/upload?trip=${encodeURIComponent(trip.id)}`);
  };

  // Over the whole window, it goes on <body> so no card or grid can cover it.
  const dropOverlay = (
    <div className={cx('drop-overlay', overlay === 'box' && 'drop-overlay-box')}>
      <div className="drop-overlay-card">
        <CloudUpload size={32} aria-hidden="true" />
        <p>
          Drop to upload to <strong>{tripLabel(trip)}</strong>
        </p>
        <p className="drop-overlay-sub">Add details or change the trip before uploading</p>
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
    </div>
  );
}
