// Getting pictures and videos ready on the phone before they're sent (requirements §8): photos
// are resized and re-encoded (which also drops their location), stickers and custom emoji keep
// their transparency, and videos give their size, length and a first frame for the bubble
// that shows while they upload. The size maths is pure and tested in images.test.ts.

/** The size a picture gets so its long side is at most `maxPx` (never made bigger). */
export function fitWithin(
  width: number,
  height: number,
  maxPx: number,
): { width: number; height: number } {
  if (!(width > 0) || !(height > 0)) return { width: 1, height: 1 };
  const scale = Math.min(1, maxPx / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/** Photos the browser can read and the chat takes (HEIC only where the browser reads it). */
export function isPhotoFile(file: Pick<File, 'type' | 'name'>): boolean {
  if (file.type.startsWith('image/'))
    return file.type !== 'image/gif' && file.type !== 'image/svg+xml';
  return /\.(jpe?g|png|webp|heic|heif)$/i.test(file.name);
}

export function isVideoFile(file: Pick<File, 'type' | 'name'>): boolean {
  if (file.type.startsWith('video/')) return true;
  return !file.type && /\.(mp4|m4v|mov|webm|3gp|mkv)$/i.test(file.name);
}

/** A video's type for the upload: its own, or one guessed from its name. */
export function videoMime(file: Pick<File, 'type' | 'name'>): string {
  if (/^video\/[a-z0-9][a-z0-9.+-]{0,40}$/.test(file.type)) return file.type;
  const ext = /\.([a-z0-9]+)$/i.exec(file.name)?.[1]?.toLowerCase();
  if (ext === 'mov') return 'video/quicktime';
  if (ext === 'webm') return 'video/webm';
  if (ext === '3gp') return 'video/3gpp';
  if (ext === 'mkv') return 'video/x-matroska';
  return 'video/mp4';
}

const CANT = 'This browser can’t prepare that picture.';

function toBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error(CANT))), type, quality),
  );
}

async function decode(file: Blob): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(file);
  } catch {
    throw new Error('That picture couldn’t be read. Try a JPEG or PNG.');
  }
}

export interface PreparedImage {
  blob: Blob;
  width: number;
  height: number;
}

/**
 * Resizes a picture so its long side is at most `maxPx` and re-encodes it: JPEG for photos
 * (which drops the location and other details stored in the file), or PNG/WebP keeping
 * transparency for stickers and custom emoji.
 */
export async function resizeImage(
  file: Blob,
  maxPx: number,
  type: 'image/jpeg' | 'image/png' | 'image/webp' = 'image/jpeg',
  quality = 0.85,
): Promise<PreparedImage> {
  const bitmap = await decode(file);
  const size = fitWithin(bitmap.width, bitmap.height, maxPx);
  const canvas = document.createElement('canvas');
  canvas.width = size.width;
  canvas.height = size.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    bitmap.close();
    throw new Error(CANT);
  }
  if (type === 'image/jpeg') {
    // JPEG has no transparency: a transparent PNG gets a white background, not a black one.
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, size.width, size.height);
  }
  ctx.drawImage(bitmap, 0, 0, size.width, size.height);
  bitmap.close();
  const blob = await toBlob(canvas, type, quality);
  return { blob, ...size };
}

/** Centered square crop and output side (never upscaled) for circular profile photos. */
export function squareCrop(
  width: number,
  height: number,
  maxPx: number,
): { sx: number; sy: number; sSize: number; size: number } {
  if (!(width > 0) || !(height > 0)) return { sx: 0, sy: 0, sSize: 1, size: 1 };
  const sSize = Math.min(width, height);
  const sx = Math.floor((width - sSize) / 2);
  const sy = Math.floor((height - sSize) / 2);
  const size = Math.max(1, Math.min(sSize, maxPx));
  return { sx, sy, sSize, size };
}

/**
 * Center-crops a profile photo to a square of at most `maxPx` and re-encodes it as JPEG
 * (dropping EXIF location and camera metadata).
 */
export async function prepareAvatar(file: Blob, maxPx: number): Promise<PreparedImage> {
  const bitmap = await decode(file);
  const crop = squareCrop(bitmap.width, bitmap.height, maxPx);
  const canvas = document.createElement('canvas');
  canvas.width = crop.size;
  canvas.height = crop.size;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    bitmap.close();
    throw new Error(CANT);
  }
  // JPEG has no transparency: give transparent PNGs a white background instead of black.
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, crop.size, crop.size);
  ctx.drawImage(bitmap, crop.sx, crop.sy, crop.sSize, crop.sSize, 0, 0, crop.size, crop.size);
  bitmap.close();
  const blob = await toBlob(canvas, 'image/jpeg', 0.85);
  return { blob, width: crop.size, height: crop.size };
}

/** A picture's size, without changing it (GIFs added as they are). */
export async function imageSize(file: Blob): Promise<{ width: number; height: number }> {
  const bitmap = await decode(file);
  const size = { width: bitmap.width, height: bitmap.height };
  bitmap.close();
  return size;
}

export interface VideoInfo {
  width: number | null;
  height: number | null;
  durationMs: number | null;
  /** The first frame, for the bubble while it uploads (null if the browser can't play it). */
  poster: Blob | null;
}

/** Reads a video's size and length from a <video> element, and grabs a frame near the start. */
export function videoInfo(file: Blob, timeoutMs = 8000): Promise<VideoInfo> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    let info: VideoInfo = { width: null, height: null, durationMs: null, poster: null };
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
      resolve(info);
    };
    const timer = window.setTimeout(done, timeoutMs);
    video.onerror = done;
    video.onloadedmetadata = () => {
      info = {
        ...info,
        width: video.videoWidth || null,
        height: video.videoHeight || null,
        durationMs: Number.isFinite(video.duration) ? Math.round(video.duration * 1000) : null,
      };
      // A frame just after the start (the very first is often black).
      try {
        video.currentTime = Math.min(0.1, (video.duration || 1) / 2);
      } catch {
        done();
      }
    };
    video.onseeked = () => {
      try {
        const size = fitWithin(video.videoWidth, video.videoHeight, 640);
        const canvas = document.createElement('canvas');
        canvas.width = size.width;
        canvas.height = size.height;
        const ctx = canvas.getContext('2d');
        if (!ctx) return done();
        ctx.drawImage(video, 0, 0, size.width, size.height);
        canvas.toBlob(
          (b) => {
            info = { ...info, poster: b };
            done();
          },
          'image/jpeg',
          0.8,
        );
      } catch {
        done();
      }
    };
    video.src = url;
  });
}
