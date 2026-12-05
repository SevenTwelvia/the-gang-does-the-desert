// Desktop Home's upload card (Desktop-Home mockup): drop photos and videos on it, or choose
// files, for the current trip or another ("change trip").

import { useRef, useState } from 'react';
import { MEDIA_ACCEPT } from '@dg/shared/client';
import { CloudUpload, Upload as UploadIcon } from 'lucide-react';
import { Button } from '../../components/ui';
import { refusedNote, useMediaQueue } from '../../lib/mediaQueue';
import { useToast } from '../../session';
import { MediaDropZone } from './DropZone';
import { UploadTripSheet, type UploadTrip } from './uploadParts';

/**
 * Desktop Home's upload card (Desktop-Home mockup): drop photos and videos on it, or choose
 * files; they go to the current trip unless "change trip" picks another.
 */
export function UploadDropCard({
  trip,
  onChosen,
}: {
  trip: UploadTrip;
  /** Files were chosen and queued (Home opens the Upload screen to show them going). */
  onChosen: (trip: UploadTrip) => void;
}) {
  const queue = useMediaQueue();
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [picked, setPicked] = useState<UploadTrip | null>(null);
  const [choosing, setChoosing] = useState(false);
  const target = picked ?? trip;
  return (
    <MediaDropZone trip={target} overlay="box">
      <section className="upload-drop-card" aria-labelledby="upload-drop-h">
        <span className="upload-drop-icon" aria-hidden="true">
          <CloudUpload size={28} />
        </span>
        <div className="upload-drop-text">
          <h2 id="upload-drop-h">
            Drag photos and videos here to upload — great for camera and drone files
          </h2>
          <p>
            Full quality, up to about 10 GB a file. They go to {target.name} (
            <button type="button" className="link-button" onClick={() => setChoosing(true)}>
              change trip
            </button>
            ). RAW photos aren’t supported.
          </p>
        </div>
        <Button
          variant="secondary"
          icon={<UploadIcon size={18} aria-hidden="true" />}
          onClick={() => input.current?.click()}
        >
          Choose files
        </Button>
        <input
          ref={input}
          type="file"
          accept={MEDIA_ACCEPT}
          multiple
          hidden
          aria-label={`Choose photos and videos to upload to ${target.name}`}
          onChange={(e) => {
            const files = [...(e.target.files ?? [])];
            e.target.value = '';
            if (!files.length) return;
            const r = queue.add(files, target);
            if (r.refused.length) {
              toast(refusedNote(files.filter((f) => r.refused.includes(f.name))));
            }
            if (r.ids.length) onChosen(target);
          }}
        />
      </section>
      <UploadTripSheet
        open={choosing}
        onClose={() => setChoosing(false)}
        currentId={target.id}
        onPick={(t) => {
          setChoosing(false);
          setPicked(t.id === trip.id ? null : t);
        }}
      />
    </MediaDropZone>
  );
}
