import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import type { PrizeCategorySummary } from '@dg/shared/client';
import { BallotRow } from './parts';

afterEach(cleanup);

const skipped: PrizeCategorySummary = {
  id: 'c1',
  position: 1,
  name: 'Quote of the Trip',
  description: '',
  emoji: '💬',
  loser: false,
  kinds: 'message',
  crown: false,
  nomineeCount: 3,
  myVote: 'skipped',
  reigning: [],
};

function row(readOnly: boolean) {
  render(
    <MemoryRouter>
      <ul>
        <BallotRow c={skipped} to="/prizes/c1" readOnly={readOnly} />
      </ul>
    </MemoryRouter>,
  );
  return screen.getByRole('link').textContent;
}

describe('a skipped category on the ballot', () => {
  it('invites a vote while voting is open', () => {
    expect(row(false)).toContain('Skipped · you can still vote');
  });

  it('only says it was skipped once the ballot can’t change', () => {
    const text = row(true);
    expect(text).toContain('You skipped it');
    expect(text).not.toContain('you can still vote');
  });
});
