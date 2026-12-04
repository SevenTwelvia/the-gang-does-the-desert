import { contrastRatio, mix, type TripCover } from '@dg/shared/client';

const PROPS = ['--trip-accent', '--trip-ink', '--trip-ink-dark', '--trip-soft', '--trip-soft-dark'];

/** A tinted background that the accent text still reads on (4.5:1). */
function soft(accent: string, ink: string, base: string, start: number): string {
  for (let amount = start; amount > 0; amount -= 0.02) {
    const bg = mix(accent, amount, base);
    if (contrastRatio(ink, bg) >= 4.5) return bg;
  }
  return base;
}

/**
 * Colours the app with the current trip's accent (from its cover photo), or puts the app's own
 * colours back. Set on the page root through the style object, which the CSP allows.
 */
export function applyTripAccent(
  cover: Pick<TripCover, 'accent' | 'accentInk' | 'accentInkDark'> | null,
): void {
  const style = document.documentElement.style;
  if (!cover) {
    PROPS.forEach((p) => style.removeProperty(p));
    return;
  }
  style.setProperty('--trip-accent', cover.accent);
  style.setProperty('--trip-ink', cover.accentInk);
  style.setProperty('--trip-ink-dark', cover.accentInkDark);
  style.setProperty('--trip-soft', soft(cover.accent, cover.accentInk, '#ffffff', 0.12));
  style.setProperty('--trip-soft-dark', soft(cover.accent, cover.accentInkDark, '#1c1917', 0.28));
}

/** The photo's average colour, from a small copy of it (picked on the phone before upload). */
export function averageColour(image: CanvasImageSource): string {
  const canvas = document.createElement('canvas');
  canvas.width = 24;
  canvas.height = 24;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return '#bf5522';
  ctx.drawImage(image, 0, 0, 24, 24);
  const { data } = ctx.getImageData(0, 0, 24, 24);
  // Weighted toward colourful pixels, so a sunset reads as orange rather than grey.
  let r = 0;
  let g = 0;
  let b = 0;
  let total = 0;
  for (let i = 0; i < data.length; i += 4) {
    const pr = data[i]!;
    const pg = data[i + 1]!;
    const pb = data[i + 2]!;
    const weight = 1 + (Math.max(pr, pg, pb) - Math.min(pr, pg, pb)) / 16;
    r += pr * weight;
    g += pg * weight;
    b += pb * weight;
    total += weight;
  }
  const hex = (v: number) =>
    Math.round(v / total)
      .toString(16)
      .padStart(2, '0');
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}

/**
 * Resizes a photo to at most `maxPx` on its long side and re-encodes it as JPEG, which also drops
 * its location and other details stored in the file.
 */
export async function preparePhoto(
  file: File,
  maxPx: number,
): Promise<{ blob: Blob; colour: string; url: string }> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxPx / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('This browser can’t prepare photos.');
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const colour = averageColour(bitmap);
  bitmap.close();
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, 'image/jpeg', 0.85),
  );
  if (!blob) throw new Error('This browser can’t prepare photos.');
  return { blob, colour, url: URL.createObjectURL(blob) };
}
