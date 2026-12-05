// SHA-256 of a file on this device, as lowercase hex: the upload queue asks the server whether a
// photo or video is already in the trip before sending it (POST /api/media/check).

/** Lowercase hex of some bytes. */
export function toHex(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let out = '';
  for (const b of view) out += b.toString(16).padStart(2, '0');
  return out;
}

/**
 * The file's SHA-256. Web Crypto has no streaming digest, so the file is read whole: the queue
 * only hashes files up to MEDIA_HASH_MAX_BYTES (256 MB).
 */
export async function sha256Hex(blob: Blob): Promise<string> {
  const data = await blob.arrayBuffer();
  return toHex(await crypto.subtle.digest('SHA-256', data));
}
