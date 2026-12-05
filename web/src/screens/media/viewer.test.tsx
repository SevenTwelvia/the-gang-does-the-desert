import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { MediaItem } from '@dg/shared/client';
import type { ItemControls } from './ItemDetails';
import { MediaStage, MoreMenu } from './Viewer';
import { STOPPED, startVideo } from './video';

// jsdom has no media playback: play() and load() do nothing here.
beforeEach(() => {
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const flush = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));

function videoItem(over: Partial<MediaItem> = {}): MediaItem {
  return {
    id: 'm1',
    type: 'video',
    status: 'ready',
    caption: 'Dust devil',
    uploader: { id: 'u1', nickname: 'Sandy', avatar: null },
    display: null,
    thumb: null,
    width: 1920,
    height: 1080,
    durationMs: 42_000,
    video: { hls: null, mp4: '/api/files/clip.mp4' },
    ...over,
  } as unknown as MediaItem;
}

describe('playing a video', () => {
  it('says so when the browser can’t play the file itself', async () => {
    const video = document.createElement('video');
    const onError = vi.fn();
    const stop = await startVideo(video, videoItem(), onError);
    video.dispatchEvent(new Event('error'));
    expect(onError).toHaveBeenCalledWith(STOPPED);
    // Torn down: a later error (the source cleared) says nothing.
    stop();
    onError.mockClear();
    video.dispatchEvent(new Event('error'));
    expect(onError).not.toHaveBeenCalled();
  });

  it('shows the error and the Play button again, so it can be tried again', async () => {
    const { container } = render(<MediaStage item={videoItem()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Play video, 0:42' }));
    await flush();
    const video = container.querySelector('video')!;
    expect(video).not.toBeNull();
    act(() => void video.dispatchEvent(new Event('error')));
    expect(screen.getByRole('alert').textContent).toBe(STOPPED);
    const play = screen.getByRole('button', { name: 'Play video, 0:42' });
    fireEvent.click(play);
    await flush();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(container.querySelector('video')).not.toBeNull();
  });
});

describe('the viewer’s More menu', () => {
  it('keeps focus on More options when an action closes the menu', () => {
    const setSheet = vi.fn();
    const item = {
      ...videoItem({ type: 'photo', video: null }),
      hidden: false,
      deletedAt: null,
      inUse: [],
      takedowns: { mine: null, open: [] },
      can: { manage: true, requestTakedown: false, setCover: false },
    } as unknown as MediaItem;
    const controls = { setSheet, actions: null } as unknown as ItemControls;
    render(<MoreMenu item={item} controls={controls} />);
    const more = screen.getByRole('button', { name: 'More options' });
    fireEvent.click(more);
    const edit = screen.getByRole('button', { name: 'Edit caption' });
    edit.focus();
    fireEvent.click(edit);
    expect(setSheet).toHaveBeenCalledWith('edit');
    expect(screen.queryByRole('button', { name: 'Edit caption' })).toBeNull();
    expect(document.activeElement).toBe(more);
  });
});
