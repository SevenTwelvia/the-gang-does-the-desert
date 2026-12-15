// Downloads from Media: picked items as separate originals or one zip (up to 500), and the whole
// trip as a zip of the originals ("Download the whole trip · 2.4 GB zip of the originals").

import { useState } from 'react';
import { Download, FileArchive, X } from 'lucide-react';
import { MEDIA_ZIP_PICK_MAX } from '@dg/shared/client';
import { mediaUrls } from '../../api/media';
import { cx } from '../../components/ui';
import { useMe } from '../../session';
import { SelectPrizeButton } from '../prizes/TargetSheet';
import { formatBytes } from './timeline';

/** Separate files start one after another; past this many, the zip is the better choice. */
export const ORIGINALS_PICK_MAX = 20;

/** Starts a download the browser handles itself (the server sends it as an attachment). */
export function startDownload(url: string): void {
  const a = document.createElement('a');
  a.href = url;
  a.download = '';
  a.rel = 'noopener';
  document.body.append(a);
  a.click();
  a.remove();
}

/** Each original as its own file, a moment apart so the browser takes them all. */
export function downloadOriginals(ids: string[]): void {
  ids.forEach((id, i) => window.setTimeout(() => startDownload(mediaUrls.original(id)), i * 700));
}

/**
 * Select mode's bar: "3 selected", then Download originals, Download as zip, Use as prize
 * evidence (while voting is open), Clear (wide) or Cancel (phones). Phones show it above the tab bar.
 */
export function SelectBar({
  tripId,
  ids,
  onClear,
  onCancel,
  onSelectAll,
  allSelected,
  wide,
}: {
  tripId: string;
  ids: string[];
  onClear: () => void;
  onCancel: () => void;
  onSelectAll?: () => void;
  allSelected?: boolean;
  wide: boolean;
}) {
  const me = useMe();
  const [started, setStarted] = useState(false);
  const n = ids.length;
  const tooManyFiles = n > ORIGINALS_PICK_MAX;
  const tooManyZip = n > MEDIA_ZIP_PICK_MAX;
  const note = !n
    ? wide
      ? 'Click tiles to select'
      : 'Tap tiles to select'
    : tooManyZip
      ? me.isAdmin
        ? `Up to ${MEDIA_ZIP_PICK_MAX} in one zip. Download the whole trip for more.`
        : `Up to ${MEDIA_ZIP_PICK_MAX} in one zip.`
      : tooManyFiles
        ? `Over ${ORIGINALS_PICK_MAX}? Download them as a zip.`
        : started
          ? 'Download started'
          : '';
  const done = (fn: () => void) => () => {
    fn();
    setStarted(true);
  };
  return (
    <div
      className={cx('media-selectbar', wide && 'is-wide')}
      role="toolbar"
      aria-label={`Download selected photos and videos`}
    >
      <span className="media-selectbar-text" aria-live="polite">
        <span className="media-selectbar-count">{n} selected</span>
        {note ? <span className="media-selectbar-note">{note}</span> : null}
      </span>
      {onSelectAll ? (
        <button type="button" className="media-selectbar-link" onClick={onSelectAll}>
          {allSelected ? 'Deselect all' : 'Select all'}
        </button>
      ) : null}
      <div className="media-selectbar-actions">
        <button
          type="button"
          className="media-selectbar-btn is-primary"
          disabled={!n || tooManyFiles}
          onClick={done(() => downloadOriginals(ids))}
        >
          <Download size={18} aria-hidden="true" />
          Download originals
        </button>
        <button
          type="button"
          className="media-selectbar-btn"
          disabled={!n || tooManyZip}
          onClick={done(() => startDownload(mediaUrls.zip(tripId, ids)))}
        >
          <FileArchive size={18} aria-hidden="true" />
          Download as zip
        </button>
        <SelectPrizeButton tripId={tripId} ids={ids} onDone={onCancel} />
        {wide ? (
          <button
            type="button"
            className="media-selectbar-link"
            disabled={!n}
            onClick={() => {
              onClear();
              setStarted(false);
            }}
          >
            Clear
          </button>
        ) : (
          <button
            type="button"
            className="media-selectbar-close"
            aria-label="Stop selecting"
            onClick={onCancel}
          >
            <X size={20} aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
}

/** "Download the whole trip · 2.4 GB zip of the originals". */
export function WholeTripDownload({ tripId, bytes }: { tripId: string; bytes: number }) {
  return (
    <a className="media-whole-trip" href={mediaUrls.zip(tripId)} download>
      <span className="media-whole-trip-icon" aria-hidden="true">
        <FileArchive size={20} />
      </span>
      <span className="media-whole-trip-text">
        <span className="media-whole-trip-title">Download the whole trip</span>
        <span className="media-whole-trip-sub">{formatBytes(bytes)} zip of the originals</span>
      </span>
      <Download size={20} aria-hidden="true" className="media-whole-trip-end" />
    </a>
  );
}
