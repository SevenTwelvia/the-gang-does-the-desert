import { describe, expect, it } from 'vitest';

describe('trip dates in the trip picker', () => {
  it('shows the trip’s own days east of UTC+12 too', async () => {
    // UTC+14 all year: noon UTC is already the next day there.
    const before = process.env.TZ;
    process.env.TZ = 'Pacific/Kiritimati';
    try {
      const { tripDates } = await import('./timeline');
      expect(tripDates({ startDate: '2028-07-27', endDate: '2028-07-31' })).toMatch(
        /^Jul 27\s*–\s*31, 2028$/,
      );
      expect(tripDates({ startDate: '2028-01-30', endDate: '2028-02-02' })).toMatch(
        /^Jan 30\s*–\s*Feb 2, 2028$/,
      );
    } finally {
      process.env.TZ = before;
    }
  });
});
