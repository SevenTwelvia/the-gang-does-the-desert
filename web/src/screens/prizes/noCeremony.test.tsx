// A trip whose voting closed with categories but no nominees: nothing to reveal, so no ceremony
// (requirements §12). Home, Past trip and the organizer tools say so instead of promising one.

import { afterEach, describe, expect, it } from 'vitest';
import type { ReactNode } from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { HomePrizes, PrizeCategorySummary, PrizesView } from '@dg/shared/client';
import { HomeWinners } from '../HomePrizes';
import { TripWinners } from '../PastTripWinners';
import { OrganizerTools } from './Organizer';
import { noCeremony } from './text';

afterEach(cleanup);

const TZ = 'America/Los_Angeles';
const CLOSES = Date.UTC(2028, 0, 30, 6);

function category(id: string, nomineeCount: number): PrizeCategorySummary {
  return {
    id,
    position: 1,
    name: `Category ${id}`,
    description: '',
    emoji: '🏕️',
    loser: false,
    kinds: 'any',
    crown: false,
    nomineeCount,
    myVote: null,
    reigning: [],
  };
}

function view(over: Partial<PrizesView> = {}): PrizesView {
  return {
    trip: {
      id: 't1',
      name: 'Golden Hour',
      startDate: '2028-01-27',
      endDate: '2028-01-30',
      timeZone: TZ,
      year: 2028,
      cover: null,
    },
    phase: 'closed',
    opensAt: CLOSES - 3 * 86_400_000,
    closesAt: CLOSES,
    closeMoved: false,
    finalized: true,
    categories: [category('c1', 0), category('c2', 0)],
    suggestions: [],
    progress: null,
    turnout: { voted: 0, going: 4 },
    ceremony: { status: 'none', host: null, startedAt: null, finishedAt: null },
    results: null,
    can: {
      vote: false,
      nominate: false,
      suggest: false,
      editList: false,
      copyCategories: false,
      finalize: false,
      moveClose: true,
      runCeremony: false,
    },
    ...over,
  };
}

function home(over: Partial<HomePrizes> = {}): HomePrizes {
  return {
    tripId: 't1',
    phase: 'closed',
    closesAt: CLOSES,
    progress: null,
    results: null,
    ceremonyAt: null,
    nothingToReveal: true,
    ...over,
  };
}

function show(ui: ReactNode): string {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );
  return document.body.textContent ?? '';
}

describe('a trip that closed with no nominees', () => {
  it('is only the closed phase with no nominee in any category', () => {
    expect(noCeremony(view())).toBe(true);
    expect(noCeremony(view({ categories: [category('c1', 0), category('c2', 1)] }))).toBe(false);
    expect(noCeremony(view({ phase: 'voting' }))).toBe(false);
  });

  it('says there’s no ceremony on Home', () => {
    const text = show(<HomeWinners prizes={home()} year="2028" timeZone={TZ} />);
    expect(text).toContain('No nominees this time, so no ceremony');
    expect(text).not.toContain('Winners revealed at the ceremony');
    expect(text).not.toContain('Results stay secret');
  });

  it('still promises the ceremony on Home when there is something to reveal', () => {
    const text = show(
      <HomeWinners prizes={home({ nothingToReveal: false })} year="2028" timeZone={TZ} />,
    );
    expect(text).toContain('Winners revealed at the ceremony');
  });

  it('says there were no nominees on Past trip', () => {
    const text = show(<TripWinners view={view()} />);
    expect(text).toContain('No nominees this time');
    expect(text).not.toContain('Winners revealed at the ceremony');
  });

  it('drops the ceremony from the organizer tools, keeping Move close time', () => {
    show(<OrganizerTools view={view()} />);
    expect(screen.getByText('No nominees, so no ceremony')).toBeTruthy();
    expect(screen.queryByText('Start ceremony')).toBeNull();
    expect(screen.queryByText('Present on TV')).toBeNull();
    expect(screen.getByRole('button', { name: /Move close time/ })).toBeTruthy();
  });

  it('keeps Start ceremony for a closed trip with a nominee', () => {
    show(
      <OrganizerTools
        view={view({
          categories: [category('c1', 2)],
          can: { ...view().can, runCeremony: true },
        })}
      />,
    );
    expect(screen.getByText('Start ceremony')).toBeTruthy();
    expect(screen.queryByText('No nominees, so no ceremony')).toBeNull();
  });
});
