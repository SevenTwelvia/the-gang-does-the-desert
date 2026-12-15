import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { MediaTimeline } from '@dg/shared/client';
import type * as mediaApiMod from '../../api/media';
import type * as mediaQueueMod from '../../lib/mediaQueue';
import type { MediaQueue, QueueEntry } from '../../lib/mediaQueue';

const me = { id: 'u1', nickname: 'Sandy', isAdmin: false, avatar: null };
const toast = vi.fn();
let queueState: MediaQueue;
let timelineData: MediaTimeline;

vi.mock('../../session', () => ({
  useMe: () => me,
  useToast: () => toast,
}));

const timelineSpy = vi.fn();
let timelinesByTrip: Record<string, MediaTimeline> = {};

vi.mock('../../api/media', async (orig) => {
  const actual = await orig<typeof mediaApiMod>();
  return {
    ...actual,
    useMediaTimeline: (tripId?: string, opts?: { enabled?: boolean; keepPrevious?: boolean }) => {
      timelineSpy(tripId, opts);
      return {
        data: (tripId ? timelinesByTrip[tripId] : undefined) ?? timelineData,
        isPending: false,
        isPlaceholderData: false,
        isError: false,
        error: null,
        fetchStatus: 'idle',
      };
    },
  };
});

vi.mock('../../lib/mediaQueue', async (orig) => {
  const actual = await orig<typeof mediaQueueMod>();
  return {
    ...actual,
    useMediaQueue: () => queueState,
  };
});

import { MediaDropZone } from './DropZone';
import { MediaUpload, QueueList } from './Upload';

function makeTimeline(): MediaTimeline {
  return {
    trip: {
      id: 't1',
      name: 'Golden Hour',
      startDate: '2028-01-27',
      endDate: '2028-01-30',
      timezone: 'America/Los_Angeles',
    },
    trips: [
      {
        id: 't1',
        name: 'Golden Hour',
        startDate: '2028-01-27',
        endDate: '2028-01-30',
        count: 0,
      },
    ],
    canUpload: true,
    items: [],
    bestOf: { count: 0, preview: [] },
    uploaders: [],
    tagged: [],
    taggable: [
      { id: 'u1', nickname: 'Sandy', avatar: null },
      { id: 'u2', nickname: 'Chef', avatar: null },
    ],
    hashtags: [{ tag: 'sunset', count: 3 }],
    totals: { count: 0, originalBytes: 0 },
    trashCount: 0,
  } as unknown as MediaTimeline;
}

function makeQueue(entries: QueueEntry[] = [], waiting = 0): MediaQueue {
  return {
    entries,
    waiting,
    add: vi.fn((files: File[]) => ({ ids: files.map((_, i) => `q${i}`), refused: [] })),
    moveTo: vi.fn(() => []),
    hold: vi.fn(),
    setDetails: vi.fn(),
    retry: vi.fn(),
    remove: vi.fn(),
    repick: vi.fn(),
    clearFinished: vi.fn(),
  };
}

function renderUpload() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/media/upload?trip=t1']}>
        <MediaUpload />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  toast.mockReset();
  timelineSpy.mockReset();
  timelinesByTrip = {};
  timelineData = makeTimeline();
  queueState = makeQueue();
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:preview');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open');
  };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('MediaUpload staging and queue UI', () => {
  it('omits removed copy and hides the queue section when empty', () => {
    renderUpload();
    expect(screen.queryByText(/Full quality/)).toBeNull();
    expect(screen.queryByText(/Nothing waiting to upload/)).toBeNull();
    expect(screen.queryByText(/Photos first, then videos/)).toBeNull();
    expect(screen.queryByText(/They upload one at a time/)).toBeNull();
  });

  it('stages files, supports batch + per-item details, and resets cleanly after uploading', () => {
    renderUpload();
    const input = screen.getByLabelText('Choose photos and videos') as HTMLInputElement;
    const f1 = new File(['a'], 'camp-1.jpg', { type: 'image/jpeg', lastModified: 1000 });
    const f2 = new File(['b'], 'camp-2.jpg', { type: 'image/jpeg', lastModified: 2000 });
    fireEvent.change(input, { target: { files: [f1, f2] } });

    // Staged, not added to queue yet.
    expect(queueState.add).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: '2 ready to upload' })).toBeTruthy();

    // Apply batch details to all 2.
    fireEvent.click(screen.getByRole('button', { name: /^Add details to all/ }));
    fireEvent.change(screen.getByLabelText('Caption for all 2'), {
      target: { value: 'Desert sunset' },
    });
    fireEvent.click(screen.getByRole('button', { name: '#sunset' }));

    // Customize only camp-2.jpg.
    fireEvent.click(screen.getByRole('button', { name: 'Edit details for camp-2.jpg' }));
    fireEvent.change(screen.getByLabelText('Caption for camp-2.jpg'), {
      target: { value: 'Coyote spotted' },
    });

    // Click Upload: each file gets its own details.
    fireEvent.click(screen.getByRole('button', { name: 'Upload 2 photos' }));
    expect(queueState.add).toHaveBeenCalledTimes(1);
    expect(queueState.add).toHaveBeenCalledWith(
      [f1, f2],
      { id: 't1', name: 'Golden Hour', startDate: '2028-01-27' },
      [
        { caption: 'Desert sunset', tags: [], hashtags: ['sunset'] },
        { caption: 'Coyote spotted', tags: [], hashtags: ['sunset'] },
      ],
    );

    // Next batch starts completely blank (no sticky caption or hashtags).
    const f3 = new File(['c'], 'morning.jpg', { type: 'image/jpeg', lastModified: 3000 });
    fireEvent.change(screen.getByLabelText('Choose photos and videos'), {
      target: { files: [f3] },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Upload 1 photo' }));
    expect(queueState.add).toHaveBeenLastCalledWith(
      [f3],
      { id: 't1', name: 'Golden Hour', startDate: '2028-01-27' },
      [{ caption: '', tags: [], hashtags: [] }],
    );
  });

  it('shows "Waiting to upload" only when items are queued and omits "Photos first, then videos"', () => {
    const empty = render(<QueueList queue={makeQueue([], 0)} tripId="t1" />);
    expect(empty.container.innerHTML).toBe('');
    empty.unmount();

    const q = makeQueue(
      [
        {
          id: 'e1',
          tripId: 't1',
          tripName: '2028 · Golden Hour',
          name: 'camp.jpg',
          size: 1024,
          kind: 'photo',
          status: 'waiting',
          progress: 0,
          error: null,
          duplicateOf: null,
          mediaId: null,
          previewUrl: null,
          lastModified: Date.now(),
          addedAt: Date.now(),
          offline: false,
        },
      ],
      1,
    );
    render(<QueueList queue={q} tripId="t1" />);
    expect(screen.getByRole('heading', { name: 'Waiting to upload' })).toBeTruthy();
    expect(screen.queryByText('Photos first, then videos')).toBeNull();
  });

  it('lets you remove individual staged files and resets batch details when cleared', () => {
    renderUpload();
    const input = screen.getByLabelText('Choose photos and videos') as HTMLInputElement;
    const f1 = new File(['a'], 'keep.jpg', { type: 'image/jpeg', lastModified: 1000 });
    const f2 = new File(['b'], 'drop-me.jpg', { type: 'image/jpeg', lastModified: 2000 });
    fireEvent.change(input, { target: { files: [f1, f2] } });

    fireEvent.click(screen.getByRole('button', { name: /^Add details to all/ }));
    fireEvent.change(screen.getByLabelText('Caption for all 2'), {
      target: { value: 'Temporary caption' },
    });

    // Remove one file; only the other uploads.
    fireEvent.click(screen.getByRole('button', { name: 'Remove drop-me.jpg' }));
    expect(screen.getByRole('heading', { name: '1 ready to upload' })).toBeTruthy();

    // Clearing removes the remaining file and resets batch details so next pick is blank.
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(screen.queryByRole('heading', { name: /ready to upload/ })).toBeNull();

    const f3 = new File(['c'], 'fresh.jpg', { type: 'image/jpeg', lastModified: 3000 });
    fireEvent.change(screen.getByLabelText('Choose photos and videos'), {
      target: { files: [f3] },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Upload 1 photo' }));
    expect(queueState.add).toHaveBeenCalledWith(
      [f3],
      { id: 't1', name: 'Golden Hour', startDate: '2028-01-27' },
      [{ caption: '', tags: [], hashtags: [] }],
    );
  });

  it('routes files dropped onto MediaDropZone to the Upload screen staged', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const trip = { id: 't1', name: 'Golden Hour', startDate: '2028-01-27' };
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/media']}>
          <Routes>
            <Route
              path="/media"
              element={
                <MediaDropZone trip={trip}>
                  <div>Media grid</div>
                </MediaDropZone>
              }
            />
            <Route path="/media/upload" element={<MediaUpload />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const dropped = new File(['z'], 'dropped-sunset.jpg', {
      type: 'image/jpeg',
      lastModified: 4000,
    });
    fireEvent.drop(screen.getByText('Media grid'), {
      dataTransfer: { types: ['Files'], files: [dropped] },
    });

    expect(screen.getByRole('heading', { name: '1 ready to upload' })).toBeTruthy();
    expect(screen.getByText('dropped-sunset.jpg')).toBeTruthy();
    expect(queueState.add).not.toHaveBeenCalled();
  });

  it('keeps staged files when changing trips and requests keepPrevious on useMediaTimeline', () => {
    const trip1 = makeTimeline();
    const trip2 = {
      ...makeTimeline(),
      trip: {
        id: 't2',
        name: 'Mirage',
        startDate: '2027-01-20',
        endDate: '2027-01-23',
        timezone: 'America/Los_Angeles',
      },
    } as unknown as MediaTimeline;
    const bothTrips = [
      { id: 't1', name: 'Golden Hour', startDate: '2028-01-27', endDate: '2028-01-30', count: 0 },
      { id: 't2', name: 'Mirage', startDate: '2027-01-20', endDate: '2027-01-23', count: 0 },
    ];
    trip1.trips = bothTrips;
    trip2.trips = bothTrips;
    timelineData = trip1;
    timelinesByTrip = { t1: trip1, t2: trip2 };
    timelineSpy.mockClear();

    renderUpload();
    expect(timelineSpy).toHaveBeenCalledWith('t1', { keepPrevious: true });

    const f1 = new File(['a'], 'keep-across-trip.jpg', { type: 'image/jpeg', lastModified: 5000 });
    fireEvent.change(screen.getByLabelText('Choose photos and videos'), {
      target: { files: [f1] },
    });
    expect(screen.getByRole('heading', { name: '1 ready to upload' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Change trip' }));
    fireEvent.click(screen.getByRole('button', { name: /Mirage/ }));

    expect(screen.getByText(/2027 · Mirage/)).toBeTruthy();
    expect(screen.getByRole('heading', { name: '1 ready to upload' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Upload 1 photo' }));
    expect(queueState.add).toHaveBeenCalledWith(
      [f1],
      { id: 't2', name: 'Mirage', startDate: '2027-01-20' },
      [{ caption: '', tags: [], hashtags: [] }],
    );
    timelinesByTrip = {};
  });
});
