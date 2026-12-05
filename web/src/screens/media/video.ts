// Playing a Media video: uploads stream HLS (natively on iPhone and Safari, through hls.js
// elsewhere), chat videos play their MP4. hls.js loads only when a video starts, from its own
// chunk (named hls-*.js, which the service worker never precaches), with its worker off so the
// CSP keeps worker-src 'self'.

// A type only: erased from the build, so hls.js itself still loads lazily below.
import type HlsPlayer from 'hls.js';
import type { MediaItem } from '@dg/shared/client';

export type VideoSource = { kind: 'hls' | 'mp4'; url: string };

/** What a video item plays: its HLS master if it has one, else its MP4. */
export function videoSource(item: Pick<MediaItem, 'video'>): VideoSource | null {
  if (!item.video) return null;
  if (item.video.hls) return { kind: 'hls', url: item.video.hls };
  if (item.video.mp4) return { kind: 'mp4', url: item.video.mp4 };
  return null;
}

/**
 * Whether to hand HLS to the browser itself: only Apple's browsers (Safari, and every browser on
 * iPhone), or a browser with no MediaSource at all that says it can. Newer Chrome also answers
 * canPlayType "maybe", but its own HLS isn't proven with our single-file byte-range playlists, so
 * everything with MediaSource goes through hls.js.
 */
export function playsHlsNatively(env: {
  vendor: string;
  hasMediaSource: boolean;
  canPlayHls: boolean;
}): boolean {
  if (!env.canPlayHls) return false;
  return /apple/i.test(env.vendor) || !env.hasMediaSource;
}

function hlsEnv(video: HTMLVideoElement) {
  const w = window as unknown as Record<string, unknown>;
  return {
    vendor: navigator.vendor ?? '',
    hasMediaSource: !!(w.MediaSource || w.ManagedMediaSource || w.WebKitMediaSource),
    canPlayHls: video.canPlayType('application/vnd.apple.mpegurl') !== '',
  };
}

/** Fatal errors hls.js may try to recover from before giving up. */
const NETWORK_RETRIES = 3;

/**
 * Points the video at its source and starts it. Returns a function that tears hls.js down (or
 * nothing to tear down). If HLS can't play here at all, falls back to the MP4 when there is one.
 */
export async function startVideo(
  video: HTMLVideoElement,
  item: Pick<MediaItem, 'video'>,
  onError: (message: string) => void,
): Promise<() => void> {
  const source = videoSource(item);
  const none = () => undefined;
  if (!source) {
    onError('This video can’t play here.');
    return none;
  }
  const play = () => {
    void video.play().catch(() => undefined);
  };
  if (source.kind === 'mp4' || playsHlsNatively(hlsEnv(video))) {
    video.src = source.url;
    play();
    return none;
  }
  let Hls: typeof HlsPlayer;
  try {
    Hls = (await import('hls.js')).default;
  } catch {
    // The player loads from the network (it's never kept offline).
    onError('Couldn’t load the video player. Check your connection and try again.');
    return none;
  }
  if (!Hls.isSupported()) {
    if (item.video?.mp4) {
      video.src = item.video.mp4;
      play();
    } else {
      onError('This browser can’t play this video. Download the original instead.');
    }
    return none;
  }
  const hls = new Hls({ enableWorker: false });
  // A few tries for a dropped connection or a decoding hiccup, then it gives up and says so.
  let retries = 0;
  hls.on(Hls.Events.ERROR, (_e, data) => {
    if (!data.fatal) return;
    const again = retries++ < NETWORK_RETRIES;
    if (again && data.type === Hls.ErrorTypes.NETWORK_ERROR) hls.startLoad();
    else if (again && data.type === Hls.ErrorTypes.MEDIA_ERROR) hls.recoverMediaError();
    else {
      hls.destroy();
      onError('This video stopped playing. Try again.');
    }
  });
  hls.loadSource(source.url);
  hls.attachMedia(video);
  hls.on(Hls.Events.MANIFEST_PARSED, play);
  return () => hls.destroy();
}
