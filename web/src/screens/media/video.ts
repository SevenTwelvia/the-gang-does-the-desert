// Playing a Media video: uploads stream HLS (natively on iPhone and Safari, through hls.js
// elsewhere), chat videos play their MP4. hls.js loads only when a video starts, from its own
// chunk (named hls-*.js, which the service worker never precaches), with its worker off so the
// CSP keeps worker-src 'self'.

import type { MediaItem } from '@dg/shared/client';

export type VideoSource = { kind: 'hls' | 'mp4'; url: string };

/** What a video item plays: its HLS master if it has one, else its MP4. */
export function videoSource(item: Pick<MediaItem, 'video'>): VideoSource | null {
  if (!item.video) return null;
  if (item.video.hls) return { kind: 'hls', url: item.video.hls };
  if (item.video.mp4) return { kind: 'mp4', url: item.video.mp4 };
  return null;
}

/** The browser plays HLS by itself (Safari, iPhone). */
export function playsHlsNatively(video: HTMLVideoElement): boolean {
  return video.canPlayType('application/vnd.apple.mpegurl') !== '';
}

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
  if (source.kind === 'mp4' || playsHlsNatively(video)) {
    video.src = source.url;
    play();
    return none;
  }
  const { default: Hls } = await import('hls.js');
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
  hls.on(Hls.Events.ERROR, (_e, data) => {
    if (!data.fatal) return;
    if (data.type === Hls.ErrorTypes.NETWORK_ERROR) hls.startLoad();
    else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) hls.recoverMediaError();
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
