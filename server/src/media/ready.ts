import type { Services } from '../services';
import { getMediaItem } from './access';
import { mediaRefsChanged } from './chatLink';
import { mediaChanged } from './events';
import { notifyPendingTags } from './notify';
import { indexMedia } from './search';

/**
 * Called by the processing jobs after an item's status became 'ready' (committed): the core
 * keeps search in step, tells people tagged at upload, and sends `media-changed`. Must not throw.
 */
export function onItemReady(s: Services, mediaId: string): void {
  try {
    const row = getMediaItem(s, mediaId);
    if (!row || row.status !== 'ready') return;
    indexMedia(s.db, row.id);
    // People tagged while it was processing hear about it now, once each (unless it was hidden
    // or deleted meanwhile: then when it's unhidden or restored).
    notifyPendingTags(s, row.id);
    mediaChanged(s, row.trip_id);
    mediaRefsChanged(s, row.id, row.message_id);
  } catch (err) {
    s.log.error({ err, mediaId }, 'Media: after-ready steps failed');
  }
}
