import { describe, expect, it } from 'vitest';
import { backTo, notePath } from './previousPath';

describe('back links', () => {
  it('go back to the screen before, by name', () => {
    expect(backTo('/search')).toEqual({ to: '/', label: 'Home' });
    notePath('/chat');
    // Search is opening: the layout hasn't noted it yet.
    expect(backTo('/search')).toEqual({ to: '/chat', label: 'Chat' });
    notePath('/search');
    notePath('/search?q=tumble');
    expect(backTo('/search')).toEqual({ to: '/chat', label: 'Chat' });
    notePath('/money/pools?trip=t1');
    notePath('/search');
    expect(backTo('/search')).toEqual({ to: '/money/pools?trip=t1', label: 'Money' });
  });
});
