import { describe, expect, it } from 'vitest';
import { NO_DETAILS } from '../../lib/mediaQueue';
import {
  applyBatchChange,
  handoffDroppedFiles,
  takeDroppedFiles,
  uploadButtonLabel,
  type StagedItem,
} from './uploadStage';

function staged(id: string, details = NO_DETAILS, kind: 'photo' | 'video' = 'photo'): StagedItem {
  return {
    id,
    file: new File(['x'], `${id}.jpg`, { type: 'image/jpeg' }),
    kind,
    previewUrl: null,
    details: { caption: details.caption, tags: [...details.tags], hashtags: [...details.hashtags] },
  };
}

describe('applyBatchChange', () => {
  it('updates matching captions without clobbering per-item custom captions', () => {
    const prev = { caption: 'Sunset', tags: [], hashtags: [] };
    const items = [
      staged('a', { caption: 'Sunset', tags: [], hashtags: [] }),
      staged('b', { caption: 'Custom shot', tags: [], hashtags: [] }),
    ];
    const next = applyBatchChange(items, prev, { caption: 'Golden hour', tags: [], hashtags: [] });
    expect(next[0]!.details.caption).toBe('Golden hour');
    expect(next[1]!.details.caption).toBe('Custom shot');
  });

  it('merges added and removed people tags and hashtags per item', () => {
    const prev = { caption: '', tags: ['u1'], hashtags: ['sunset'] };
    const items = [
      staged('a', { caption: '', tags: ['u1', 'u2'], hashtags: ['sunset'] }),
      // Item b had u1 untagged individually, and has its own #camp tag.
      staged('b', { caption: '', tags: [], hashtags: ['sunset', 'camp'] }),
    ];
    // Batch adds u3 and #dust, removes #sunset; u1 stays checked in batch so item b stays without u1.
    const next = applyBatchChange(items, prev, {
      caption: '',
      tags: ['u1', 'u3'],
      hashtags: ['dust'],
    });
    expect(next[0]!.details).toEqual({
      caption: '',
      tags: ['u1', 'u2', 'u3'],
      hashtags: ['dust'],
    });
    expect(next[1]!.details).toEqual({
      caption: '',
      tags: ['u3'],
      hashtags: ['camp', 'dust'],
    });
  });
});

describe('uploadButtonLabel', () => {
  it('names photos, videos, or both', () => {
    expect(uploadButtonLabel([{ kind: 'photo' }])).toBe('Upload 1 photo');
    expect(uploadButtonLabel([{ kind: 'photo' }, { kind: 'photo' }])).toBe('Upload 2 photos');
    expect(uploadButtonLabel([{ kind: 'video' }])).toBe('Upload 1 video');
    expect(uploadButtonLabel([{ kind: 'video' }, { kind: 'video' }])).toBe('Upload 2 videos');
    expect(uploadButtonLabel([{ kind: 'photo' }, { kind: 'video' }])).toBe(
      'Upload 2 photos & videos',
    );
  });
});

describe('drop handoff', () => {
  it('stores dropped files once and clears after taking', () => {
    const f = new File(['a'], 'a.jpg', { type: 'image/jpeg' });
    handoffDroppedFiles([f]);
    expect(takeDroppedFiles()).toEqual([f]);
    expect(takeDroppedFiles()).toEqual([]);
  });
});
