import { CHAT_TRASH_DAYS } from '@dg/shared';
import type { Services } from '../services';
import { dropOrphanPreviews } from './previews';
import { eraseMessageMedia } from '../media/chatLink';
import { mediaChanged } from '../media/events';
import { prizesChanged } from '../prizes/events';
import { announce, getMessage, parseData, touch, type MessageRow } from './repo';

/**
 * Empties the chat's 30-day trash (requirements §4 and §8): unsent and removed messages lose
 * their text, details, files, reactions, votes, pins, bookmarks, live location and search entry
 * for good, and their link's preview once no other message shows it. The trace ("Message
 * deleted" / "Removed by admin") stays. Returns how many.
 */
export function eraseChatTrash(s: Services): number {
  const cutoff = s.now() - CHAT_TRASH_DAYS * 24 * 3_600_000;
  const due = s.db
    .prepare(
      'SELECT * FROM messages WHERE deleted IS NOT NULL AND erased_at IS NULL AND deleted_at <= ?',
    )
    .all(cutoff) as MessageRow[];
  for (const m of due) eraseMessage(s, m);
  // Their links' previews go too, once no other message shows them.
  if (due.length) dropOrphanPreviews(s);
  return due.length;
}

function eraseMessage(s: Services, m: MessageRow): void {
  const { db } = s;
  const data = parseData(m.data);
  let mediaTrips = new Set<string>();
  let prizeTrips = new Set<string>();
  const rev = db.transaction(() => {
    // Its photos and videos in Media go too (first: they point at the chat's files).
    mediaTrips = eraseMessageMedia(s, m.id);
    const attached = db
      .prepare(
        'SELECT source_file_id, file_id, poster_file_id FROM message_attachments WHERE message_id = ?',
      )
      .all(m.id) as {
      source_file_id: string | null;
      file_id: string | null;
      poster_file_id: string | null;
    }[];
    const linked = db
      .prepare('SELECT file_id FROM message_files WHERE message_id = ?')
      .all(m.id) as {
      file_id: string;
    }[];
    const fileIds = new Set<string>(
      [
        ...attached.flatMap((a) => [a.source_file_id, a.file_id, a.poster_file_id]),
        ...linked.map((l) => l.file_id),
        data.voice?.fileId ?? null,
        data.voice?.sourceFileId ?? null,
      ].filter((x): x is string => !!x),
    );
    // Link preview pictures are shared by every message with the link, so they stay.
    const previews = new Set(
      (
        db
          .prepare('SELECT image_file_id FROM link_previews WHERE image_file_id IS NOT NULL')
          .all() as {
          image_file_id: string;
        }[]
      ).map((r) => r.image_file_id),
    );
    for (const table of [
      'message_attachments',
      'message_files',
      'message_reactions',
      'poll_votes',
      'message_pins',
      'message_bookmarks',
      'live_locations',
    ]) {
      db.prepare(`DELETE FROM ${table} WHERE message_id = ?`).run(m.id);
    }
    db.prepare('DELETE FROM chat_search WHERE message_id = ?').run(m.id);
    db.prepare(
      "UPDATE messages SET body = '', data = '{}', title = NULL, erased_at = ? WHERE id = ?",
    ).run(s.now(), m.id);
    // Prizes keeps a copy of a nominated or quoted message's words (its quote); an admin
    // removed it, so those go too. The nominee or evidence stays, shown as unavailable.
    prizeTrips = new Set(
      (
        db
          .prepare(
            `SELECT trip_id FROM prize_nominees WHERE message_id = ?
             UNION SELECT n.trip_id FROM prize_evidence e
               JOIN prize_nominees n ON n.id = e.nominee_id WHERE e.message_id = ?`,
          )
          .all(m.id, m.id) as { trip_id: string }[]
      ).map((r) => r.trip_id),
    );
    db.prepare("UPDATE prize_nominees SET quote = '' WHERE message_id = ?").run(m.id);
    db.prepare("UPDATE prize_evidence SET body = '' WHERE message_id = ? AND kind = 'message'").run(
      m.id,
    );
    for (const id of fileIds) if (!previews.has(id)) s.files.remove(id);
    return touch(db, m.id);
  })();
  announce(s, getMessage(db, m.id)!, rev);
  for (const tripId of mediaTrips) mediaChanged(s, tripId);
  for (const tripId of prizeTrips) prizesChanged(s, tripId);
}
