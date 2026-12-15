import { describe, expect, it } from 'vitest';
import type { QueueEntry } from '../../lib/mediaQueue';
import {
  copiedNote,
  detailsSummary,
  duplicatesNote,
  fileSize,
  fileTime,
  itemDetailsSummary,
  queueHeading,
  statusLine,
} from './uploadText';

const entry = (over: Partial<QueueEntry>): QueueEntry => ({
  id: 'e',
  tripId: 't',
  tripName: '2028 · Golden Hour',
  name: 'IMG_1.JPG',
  size: 10,
  kind: 'photo',
  status: 'waiting',
  progress: 0,
  error: null,
  duplicateOf: null,
  mediaId: null,
  previewUrl: null,
  lastModified: 0,
  addedAt: 0,
  offline: false,
  ...over,
});

describe('upload words', () => {
  it('shows sizes the way the mockup does', () => {
    expect(fileSize(2.8 * 1024 * 1024)).toBe('2.8 MB');
    expect(fileSize(486 * 1024 * 1024)).toBe('486 MB');
    expect(fileSize(640 * 1024)).toBe('640 KB');
    expect(fileSize(1.2 * 1024 ** 3)).toBe('1.2 GB');
    expect(fileSize(12)).toBe('12 bytes');
  });

  it('says where each file is', () => {
    const video = entry({ id: 'v', kind: 'video' });
    const photo = entry({ id: 'p' });
    expect(statusLine(video, [video, photo]).text).toBe('Video waits for photos first');
    expect(statusLine(video, [video]).text).toBe('Waiting');
    expect(statusLine(entry({ status: 'uploading', progress: 0.646 }), []).text).toBe(
      'Uploading 64%',
    );
    expect(statusLine(entry({ status: 'done' }), [])).toEqual({ text: 'Uploaded', tone: 'done' });
    expect(statusLine(entry({ offline: true }), []).text).toBe('Waiting for signal');
    expect(statusLine(entry({ status: 'needs-file', name: 'DJI_1.MP4' }), []).text).toBe(
      'Pick DJI_1.MP4 again to finish',
    );
  });

  it('heads the queue', () => {
    expect(queueHeading([entry({})], 3)).toBe('Waiting to upload');
    expect(queueHeading([entry({ status: 'failed' })], 0)).toBe('1 didn’t upload');
    expect(queueHeading([entry({ status: 'done' })], 0)).toBe('All uploaded');
  });

  it('sums up skipped duplicates', () => {
    expect(duplicatesNote([entry({ duplicateOf: 'Sandy' })])).toEqual({
      title: 'Skipped 1 duplicate',
      sub: 'Already uploaded by Sandy',
    });
    expect(
      duplicatesNote([entry({ duplicateOf: 'Sandy' }), entry({ duplicateOf: 'Chef' })]).sub,
    ).toBe('Already uploaded by Sandy and Chef');
  });

  it('sums up details for an item and a batch', () => {
    const names = (id: string) => (id === 'me' ? 'You' : 'Rattler');
    expect(itemDetailsSummary({ caption: '', tags: [], hashtags: [] }, names)).toBeNull();
    expect(
      itemDetailsSummary({ caption: 'Campfire', tags: ['me'], hashtags: ['dust'] }, names),
    ).toBe('“Campfire” · You · #dust');
    expect(detailsSummary({ caption: '', tags: ['me', 'r'], hashtags: ['dust'] }, names, 5)).toBe(
      'You, Rattler · #dust',
    );
    expect(detailsSummary({ caption: '', tags: [], hashtags: [] }, names, 5)).toBe(
      'Caption, people and hashtags for all 5',
    );
    expect(detailsSummary({ caption: '', tags: [], hashtags: [] }, names, 1)).toBe(
      'Caption, people and hashtags',
    );
    expect(copiedNote(5)).toBe(
      'Applies to all 5 in this upload. You can also edit any item below.',
    );
  });
});

describe('fileTime', () => {
  it('reads like the mockup: weekday, comma, time', () => {
    expect(fileTime(Date.now())).toMatch(/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{1,2}:\d{2}\s[AP]M$/);
  });
});
