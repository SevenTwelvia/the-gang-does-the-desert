import { describe, expect, it } from 'vitest';
import { AVATAR_MAX_PX, CHAT_PHOTO_MAX_PX, EMOJI_MAX_PX, STICKER_MAX_PX } from '@dg/shared/client';
import { fitWithin, isPhotoFile, isVideoFile, squareCrop, videoMime } from './images';

describe('resizing pictures', () => {
  it('shrinks the long side to the limit and keeps the shape', () => {
    expect(fitWithin(4032, 3024, 2048)).toEqual({ width: 2048, height: 1536 });
    expect(fitWithin(3024, 4032, 2048)).toEqual({ width: 1536, height: 2048 });
    expect(fitWithin(1000, 1000, STICKER_MAX_PX)).toEqual({
      width: STICKER_MAX_PX,
      height: STICKER_MAX_PX,
    });
  });

  it('never makes a small picture bigger', () => {
    expect(fitWithin(800, 600, CHAT_PHOTO_MAX_PX)).toEqual({ width: 800, height: 600 });
    expect(fitWithin(64, 64, EMOJI_MAX_PX)).toEqual({ width: 64, height: 64 });
  });

  it('keeps very long pictures at least a pixel wide', () => {
    expect(fitWithin(10000, 3, 100)).toEqual({ width: 100, height: 1 });
    expect(fitWithin(0, 0, 100)).toEqual({ width: 1, height: 1 });
  });

  it('center-crops profile photos to a square without upscaling', () => {
    expect(squareCrop(4000, 3000, AVATAR_MAX_PX)).toEqual({
      sx: 500,
      sy: 0,
      sSize: 3000,
      size: AVATAR_MAX_PX,
    });
    expect(squareCrop(1200, 1600, AVATAR_MAX_PX)).toEqual({
      sx: 0,
      sy: 200,
      sSize: 1200,
      size: AVATAR_MAX_PX,
    });
    expect(squareCrop(200, 300, AVATAR_MAX_PX)).toEqual({
      sx: 0,
      sy: 50,
      sSize: 200,
      size: 200,
    });
    expect(squareCrop(0, 0, AVATAR_MAX_PX)).toEqual({ sx: 0, sy: 0, sSize: 1, size: 1 });
  });
});

describe('telling photos from videos', () => {
  it('uses the type, or the name when a phone leaves the type empty', () => {
    expect(isPhotoFile({ type: 'image/jpeg', name: 'a.jpg' })).toBe(true);
    expect(isVideoFile({ type: 'video/quicktime', name: 'a.mov' })).toBe(true);
    expect(isVideoFile({ type: '', name: 'clip.MP4' })).toBe(true);
    expect(isPhotoFile({ type: 'application/pdf', name: 'a.pdf' })).toBe(false);
    expect(videoMime({ type: '', name: 'clip.mov' })).toBe('video/quicktime');
  });
});
