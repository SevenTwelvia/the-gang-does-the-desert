import type { Services } from '../services';
import { getMediaItem } from './access';
import { mediaRefsChanged } from './chatLink';
import { mediaChanged } from './events';
import { notifyTagged } from './notify';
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
    // People tagged while it was processing hear about it now, once each.
    const tags = s.db
      .prepare(
        `SELECT t.user_id, t.tagged_by FROM media_tags t WHERE t.media_id = ? AND NOT EXISTS (
           SELECT 1 FROM notifications n WHERE n.user_id = t.user_id AND n.type = 'media_tagged'
             AND json_extract(n.data, '$.mediaId') = t.media_id)`,
      )
      .all(row.id) as { user_id: string; tagged_by: string | null }[];
    for (const t of tags) notifyTagged(s, row, t.user_id, t.tagged_by ?? row.uploader_id);
    mediaChanged(s, row.trip_id);
    mediaRefsChanged(s, row.id, row.message_id);
  } catch (err) {
    s.log.error({ err, mediaId }, 'Media: after-ready steps failed');
  }
}
