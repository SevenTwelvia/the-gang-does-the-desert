// A video's HLS playlists (design/briefs/MEDIA-BUILD.md "Viewing and downloading"). Each size
// was stored with its playlist (videos.ts), {{FILE}} standing for its one file; the master
// playlist is put together on request from the sizes' rows.

export interface RenditionRow {
  label: number;
  width: number;
  height: number;
  bandwidth: number;
  codecs: string;
  file_id: string;
  playlist: string;
}

export const HLS_MIME = 'application/vnd.apple.mpegurl';

/** The master playlist: one line per size, smallest first, each to its own playlist. */
export function masterPlaylist(mediaId: string, rows: RenditionRow[]): string {
  const lines = ['#EXTM3U', '#EXT-X-VERSION:7', '#EXT-X-INDEPENDENT-SEGMENTS'];
  for (const r of [...rows].sort((a, b) => a.label - b.label)) {
    lines.push(
      `#EXT-X-STREAM-INF:BANDWIDTH=${r.bandwidth},RESOLUTION=${r.width}x${r.height},CODECS="${r.codecs}"`,
      `/api/media/items/${encodeURIComponent(mediaId)}/hls/${r.label}.m3u8`,
    );
  }
  return lines.join('\n') + '\n';
}

/** One size's playlist, its file at /api/files/<id> (served with Range). */
export function variantPlaylist(row: Pick<RenditionRow, 'file_id' | 'playlist'>): string {
  return row.playlist.replaceAll('{{FILE}}', `/api/files/${encodeURIComponent(row.file_id)}`);
}
