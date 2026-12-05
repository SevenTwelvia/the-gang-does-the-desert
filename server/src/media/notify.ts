import type { NotificationType } from '../notifications/notifier';
import type { PushMessage } from '../notifications/push';
import type { Services } from '../services';
import { canSeeTrip, getTrip } from '../trips/repo';
import { getUser, type UserRow } from '../users/repo';
import { canSeeItem, getMediaItem, mediaViewer, type MediaRow } from './access';

/**
 * Media alerts (category `media`): stored, sent live and pushed, respecting the Media switch and
 * mutes. The data carries the push's title, text and link, so the app shows them as sent. With
 * lock-screen previews set to names only, a push shows just its `name`. Each opens the item.
 */

export const itemUrl = (id: string) => `/media/item/${id}`;

/** "photo" or "video". */
const what = (row: Pick<MediaRow, 'type'>) => row.type;

/** One line, at most `max` characters. */
function oneLine(s: string, max = 140): string {
  const flat = s.replace(/\s+/g, ' ').trim();
  return [...flat].length > max ? `${[...flat].slice(0, max - 1).join('')}…` : flat;
}

/** People still in the group who can see the item's trip (guests: only their trips). */
function canHear(s: Services, user: UserRow | undefined, row: MediaRow): user is UserRow {
  if (!user || user.status !== 'active') return false;
  const trip = getTrip(s.db, row.trip_id);
  return !!trip && canSeeTrip(s.db, user, trip, s.now());
}

export function notifyMedia(
  s: Services,
  userId: string,
  type: NotificationType,
  data: Record<string, unknown>,
  push: PushMessage,
): void {
  s.notifier.notify(
    userId,
    type,
    { ...data, title: push.title, body: push.body, url: push.url ?? null },
    { name: 'Media', ...push },
    { category: 'media' },
  );
}

/** A comment tells the uploader (not their own). */
export function notifyComment(s: Services, row: MediaRow, by: UserRow, body: string): void {
  if (row.uploader_id === by.id) return;
  const uploader = getUser(s.db, row.uploader_id);
  if (!canHear(s, uploader, row)) return;
  notifyMedia(
    s,
    uploader.id,
    'media_comment',
    { mediaId: row.id, tripId: row.trip_id, by: by.nickname },
    {
      title: `${by.nickname} commented on your ${what(row)}`,
      body: oneLine(body),
      url: itemUrl(row.id),
      tag: `media-comment-${row.id}`,
      name: by.nickname,
    },
  );
}

/**
 * Tagging someone else tells them ("Sandy tagged you in a photo"), once per item: tagging them
 * again after the tag was removed doesn't repeat it. Only while they can see the item: a tag on
 * something hidden from them, in the trash or still processing waits (notifyPendingTags, when
 * it's ready, unhidden or restored).
 */
export function notifyTagged(s: Services, item: MediaRow, taggedId: string, byId: string): void {
  if (taggedId === byId) return;
  const person = getUser(s.db, taggedId);
  const row = getMediaItem(s, item.id);
  if (!row || !canHear(s, person, row)) return;
  if (!canSeeItem(s, mediaViewer(s, person), row)) return;
  // Who was told is kept with the item (media_tag_alerts), not read from the alerts, which
  // maintenance prunes.
  const told = s.db
    .prepare('INSERT OR IGNORE INTO media_tag_alerts (media_id, user_id) VALUES (?, ?)')
    .run(row.id, person.id);
  if (!told.changes) return;
  const by = getUser(s.db, byId);
  const name = by?.nickname ?? 'Someone';
  const trip = getTrip(s.db, row.trip_id);
  notifyMedia(
    s,
    person.id,
    'media_tagged',
    { mediaId: row.id, tripId: row.trip_id, by: name },
    {
      title: `${name} tagged you in a ${what(row)}`,
      body: row.caption ? oneLine(row.caption) : (trip?.name ?? 'Media'),
      url: itemUrl(row.id),
      tag: `media-tag-${row.id}`,
      name,
    },
  );
}

/**
 * People tagged who haven't been told yet hear about it, once each, as soon as they can see the
 * item: it became ready, was unhidden or came back from the trash.
 */
export function notifyPendingTags(s: Services, mediaId: string): void {
  const row = getMediaItem(s, mediaId);
  if (!row || row.status !== 'ready' || row.deleted_at !== null) return;
  const tags = s.db
    .prepare(
      `SELECT t.user_id, t.tagged_by FROM media_tags t WHERE t.media_id = ? AND NOT EXISTS (
         SELECT 1 FROM media_tag_alerts a WHERE a.media_id = t.media_id AND a.user_id = t.user_id)`,
    )
    .all(row.id) as { user_id: string; tagged_by: string | null }[];
  for (const t of tags) notifyTagged(s, row, t.user_id, t.tagged_by ?? row.uploader_id);
}

/** Admins and the uploader (once each) hear about a take-down request: who asked and why. */
export function notifyTakedown(
  s: Services,
  row: MediaRow,
  requester: UserRow,
  reason: string,
): void {
  const admins = s.db
    .prepare(
      "SELECT * FROM users WHERE status = 'active' AND kind = 'member' AND is_admin = 1 AND id != ?",
    )
    .all(requester.id) as UserRow[];
  const uploader = getUser(s.db, row.uploader_id);
  const people = new Map<string, UserRow>();
  if (uploader && uploader.id !== requester.id) people.set(uploader.id, uploader);
  for (const a of admins) people.set(a.id, a);
  for (const p of people.values()) {
    if (!canHear(s, p, row)) continue;
    const whose = p.id === row.uploader_id ? 'your' : `${uploader?.nickname ?? 'someone'}’s`;
    notifyMedia(
      s,
      p.id,
      'media_takedown',
      {
        mediaId: row.id,
        tripId: row.trip_id,
        requester: requester.nickname,
        reason,
      },
      {
        title: `${requester.nickname} asked to take down ${whose} ${what(row)}`,
        body: reason ? `“${oneLine(reason)}”` : 'No reason given. Hide it, delete it or keep it.',
        url: itemUrl(row.id),
        tag: `media-takedown-${row.id}`,
        name: requester.nickname,
      },
    );
  }
}

/** The person who asked hears what happened: hidden, deleted or kept. */
export function notifyTakedownDone(
  s: Services,
  row: MediaRow,
  requesterId: string,
  outcome: 'hidden' | 'deleted' | 'kept',
  by: UserRow,
): void {
  if (requesterId === by.id) return;
  const requester = getUser(s.db, requesterId);
  if (!canHear(s, requester, row)) return;
  const did = { hidden: 'hid', deleted: 'deleted', kept: 'kept' }[outcome];
  notifyMedia(
    s,
    requester.id,
    'media_takedown_done',
    { mediaId: row.id, tripId: row.trip_id, outcome, by: by.nickname },
    {
      title: `${by.nickname} ${did} the ${what(row)} you asked about`,
      body:
        outcome === 'kept'
          ? 'It stays in Media. Talk it over if it still bothers you.'
          : outcome === 'hidden'
            ? 'Nobody else sees it now.'
            : 'It’s in the trash and gets erased after 30 days.',
      url: itemUrl(row.id),
      tag: `media-takedown-${row.id}`,
      name: by.nickname,
    },
  );
}
