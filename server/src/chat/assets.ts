import type { FastifyInstance } from 'fastify';
import {
  EMOJI_MAX_BYTES,
  EMOJI_NAME_PATTERN,
  HOUSE_GIF_IMAGE_MAX_BYTES,
  HOUSE_GIF_MAX_BYTES,
  STICKER_MAX_BYTES,
  assetQuerySchema,
  cleanLine,
  type ChatAsset,
  type ChatAssets,
} from '@dg/shared';
import { requireAuth } from '../auth/guards';
import { sniffAsset } from '../files/store';
import {
  HttpError,
  badRequest,
  conflict,
  forbidden,
  notFound,
  parse,
  tooMany,
} from '../http/errors';
import type { Services } from '../services';
import { toLite } from '../trips/repo';
import type { UserRow } from '../users/repo';
import { newId } from '../util/crypto';
import { chatViewer } from './access';
import { getAsset, type AssetRow } from './repo';

type AssetKind = AssetRow['kind'];

/** What each kind may be, checked by the file's first bytes, and how big. */
const RULES: Record<AssetKind, { types: string[]; maxBytes: number; label: string }> = {
  emoji: {
    types: ['image/png', 'image/webp', 'image/gif', 'image/jpeg'],
    maxBytes: EMOJI_MAX_BYTES,
    label: 'Custom emoji must be PNG, WebP, GIF or JPEG pictures',
  },
  sticker: {
    types: ['image/png', 'image/webp', 'image/gif'],
    maxBytes: STICKER_MAX_BYTES,
    label: 'Stickers must be PNG, WebP or GIF pictures',
  },
  gif: {
    types: ['image/gif', 'image/webp', 'video/mp4'],
    maxBytes: HOUSE_GIF_MAX_BYTES,
    label: 'House GIFs must be GIF, WebP or MP4',
  },
};

/** New emoji, stickers and GIFs one person may add per hour. */
const ADDS_PER_HOUR = 30;

export function toAsset(a: AssetRow, viewer: UserRow, addedBy: UserRow | undefined): ChatAsset {
  return {
    id: a.id,
    kind: a.kind,
    name: a.name,
    url: `/api/files/${a.file_id}`,
    mime: a.mime,
    width: a.width,
    height: a.height,
    addedBy: addedBy ? toLite(addedBy) : null,
    canRemove: viewer.kind === 'member' && (viewer.is_admin === 1 || a.added_by === viewer.id),
  };
}

/**
 * Custom emoji, stickers and house GIFs (requirements §8): any member adds them, admins (or
 * whoever added one) remove them. Removed ones leave the pickers but old messages keep them.
 * Guests use them but don't add.
 */
export function registerAssetRoutes(app: FastifyInstance, s: Services): void {
  app.get('/api/chat/assets', async (req): Promise<ChatAssets> => {
    const v = chatViewer(s, requireAuth(req).user);
    const rows = s.db
      .prepare('SELECT * FROM chat_assets WHERE removed_at IS NULL ORDER BY added_at, rowid')
      .all() as AssetRow[];
    const user = s.db.prepare('SELECT * FROM users WHERE id = ?');
    const list = rows.map((a) =>
      toAsset(a, v.user, a.added_by ? (user.get(a.added_by) as UserRow | undefined) : undefined),
    );
    return {
      emoji: list.filter((a) => a.kind === 'emoji'),
      stickers: list.filter((a) => a.kind === 'sticker'),
      gifs: list.filter((a) => a.kind === 'gif'),
    };
  });

  app.delete('/api/chat/assets/:id', async (req, reply) => {
    const v = chatViewer(s, requireAuth(req).user);
    const a = getAsset(s.db, (req.params as { id: string }).id);
    if (!a) throw notFound('We couldn’t find that.');
    if (!toAsset(a, v.user, undefined).canRemove) {
      throw forbidden('Admins, or whoever added it, can remove it.');
    }
    if (a.removed_at === null) {
      s.db
        .prepare('UPDATE chat_assets SET removed_at = ?, removed_by = ? WHERE id = ?')
        .run(s.now(), v.user.id, a.id);
      s.hub.broadcast({ type: 'chat-assets' });
    }
    return reply.code(204).send();
  });

  void app.register(async (adds) => {
    for (const type of ['image/png', 'image/webp', 'image/gif', 'image/jpeg', 'video/mp4']) {
      adds.addContentTypeParser(
        type,
        { parseAs: 'buffer', bodyLimit: HOUSE_GIF_MAX_BYTES },
        (_req, body, done) => done(null, body),
      );
    }
    adds.post(
      '/api/chat/assets',
      { bodyLimit: HOUSE_GIF_MAX_BYTES },
      async (req): Promise<ChatAsset> => {
        const v = chatViewer(s, requireAuth(req).user);
        if (!v.member) throw forbidden('Guests use emoji, stickers and GIFs but don’t add them.');
        const q = parse(assetQuerySchema, req.query);
        const rule = RULES[q.kind];
        const name = cleanLine(q.name);
        if (q.kind === 'emoji' && !EMOJI_NAME_PATTERN.test(name)) {
          throw badRequest(
            'Emoji names are 2 to 32 lowercase letters, numbers or underscores.',
            'name',
          );
        }
        const bytes = req.body;
        if (!Buffer.isBuffer(bytes) || !bytes.length) throw badRequest('Choose a picture.');
        if (bytes.length > rule.maxBytes) {
          throw new HttpError(413, 'bad_request', 'That’s too big to send.');
        }
        const mime = sniffAsset(bytes);
        if (!mime || !rule.types.includes(mime)) throw badRequest(`${rule.label}.`);
        if (q.kind === 'gif' && mime !== 'video/mp4' && bytes.length > HOUSE_GIF_IMAGE_MAX_BYTES) {
          throw new HttpError(413, 'bad_request', 'That’s too big to send.');
        }
        if (s.limits.hit(`asset:${v.user.id}`, 3_600_000) > ADDS_PER_HOUR) {
          throw tooMany('That’s a lot of new ones. Try again later.', 600);
        }
        const now = s.now();
        const id = newId();
        const taken = () =>
          q.kind === 'emoji' &&
          !!s.db
            .prepare(
              "SELECT 1 FROM chat_assets WHERE kind = 'emoji' AND name = ? AND removed_at IS NULL",
            )
            .get(name);
        if (taken()) throw conflict(`There’s already a :${name}: emoji.`);
        const fileId = s.files.put(
          { kind: `chat-${q.kind}`, mime, bytes, createdBy: v.user.id },
          now,
        );
        try {
          s.db
            .prepare(
              `INSERT INTO chat_assets (id, kind, name, file_id, mime, width, height, added_by, added_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(id, q.kind, name, fileId, mime, q.width, q.height, v.user.id, now);
        } catch (err) {
          // Two people adding the same name at once: the second loses.
          s.files.remove(fileId);
          if (taken()) throw conflict(`There’s already a :${name}: emoji.`);
          throw err;
        }
        // Open apps learn of it at once, so a new :emoji: shows as a picture straight away.
        s.hub.broadcast({ type: 'chat-assets' });
        return toAsset(getAsset(s.db, id)!, v.user, v.user);
      },
    );
  });
}
