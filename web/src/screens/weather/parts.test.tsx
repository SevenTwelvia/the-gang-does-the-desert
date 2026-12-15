import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { WeatherDay } from '@dg/shared/client';
import { TRIP, averaged, day, hours } from '../../lib/weatherTestDays';
import { DayList } from './parts';

afterEach(cleanup);

const AVERAGES_LINE = 'No forecast yet · 10-year averages';

function list(days: WeatherDay[], o: { today?: string; open?: string; onToggle?: () => void }) {
  render(
    <DayList
      days={days}
      trip={TRIP}
      today={o.today ?? '2028-01-13'}
      phase="before"
      open={o.open ?? null}
      onToggle={o.onToggle ?? (() => {})}
    />,
  );
  return screen.getAllByRole('listitem').filter((li) => li.classList.contains('wx-day'));
}

describe('the day list', () => {
  it('dims the travel days, flags what bites on the trip, and marks where averages start', () => {
    const rows = list(
      [
        day('2028-01-26', { gust: 40 }),
        day('2028-01-27', { gust: 34, rainChance: 0, low: 31 }),
        day('2028-01-28', { rainChance: 40 }),
        averaged('2028-01-29'),
        averaged('2028-01-30'),
        averaged('2028-01-31'),
      ],
      {},
    );
    expect(rows).toHaveLength(6);
    const [before, thu, fri, sat, , after] = rows;
    // The drive out is windy, but travel days are never flagged.
    expect(before!.classList.contains('is-quiet')).toBe(true);
    expect(before!.textContent).toContain('Day before');
    expect(before!.querySelector('.wx-flag')).toBeNull();
    // Semantic flag tones: wind is amber, cold & rain are cool blue, 0% rain dims to a dash.
    expect(thu!.querySelector('.wx-gust.wx-flag.wx-flag-wind')?.textContent).toBe('34');
    expect(thu!.querySelector('.wx-low.wx-flag.wx-flag-cool')?.textContent).toBe('31°');
    expect(thu!.querySelector('.wx-rain.is-zero')?.textContent).toBe('–');
    expect(thu!.querySelector('.wx-chevron')).toBeTruthy();
    expect(fri!.querySelector('.wx-rain.wx-flag.wx-flag-cool')?.textContent).toBe('40%');
    expect(sat!.classList.contains('is-average')).toBe(true);
    expect(sat!.textContent).toContain(AVERAGES_LINE);
    expect(screen.getAllByText(AVERAGES_LINE)).toHaveLength(1);
    expect(after!.textContent).toContain('Day after');
  });

  it('leaves out the averages line when every day is an average', () => {
    const rows = list(
      ['2028-01-26', '2028-01-27', '2028-01-28'].map((d) => averaged(d)),
      {},
    );
    expect(rows).toHaveLength(3);
    expect(screen.queryByText(AVERAGES_LINE)).toBeNull();
    expect(rows[1]!.textContent).toContain('Average');
  });

  it('opens a day to its sky, its hours, sunrise and the stars', () => {
    const onToggle = vi.fn();
    const thu = day('2028-01-27', { gust: 34, hours: hours('2028-01-27', [12, 22, 28, 24, 16]) });
    list([thu, day('2028-01-28')], { open: '2028-01-27', onToggle });
    const open = screen.getByRole('button', { name: /^Thursday, .*Showing details$/ });
    expect(open.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Windy, worst mid-afternoon: gusts to 34 mph.')).toBeTruthy();
    expect(screen.getByText('8 mph · gusts 34 mph')).toBeTruthy();
    expect(screen.getByRole('list', { name: 'Through the day' }).children).toHaveLength(6);
    expect(screen.getByText(/^Sunrise .* · sunset /)).toBeTruthy();
    expect(screen.getByText(/^Stars from /)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Friday, .*Show details$/ }));
    expect(onToggle).toHaveBeenCalledWith('2028-01-28');
  });

  it('shows wind speeds with gusts and colored temperature bars on averaged days', () => {
    const avgDay = averaged('2028-01-29', { low: 34, high: 78, wind: 11, gust: 23 });
    const rows = list([avgDay], { open: '2028-01-29' });
    const bar = rows[0]!.querySelector<HTMLElement>('.wx-bar-fill');
    expect(bar?.style.background).toContain('linear-gradient');
    expect(screen.getByText('11 mph · gusts 23 mph')).toBeTruthy();
    expect(screen.queryByText(/of 10/)).toBeNull();
  });
});
