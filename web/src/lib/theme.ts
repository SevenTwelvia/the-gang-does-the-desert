import type { Appearance } from '@dg/shared/client';

const KEY = 'dg-appearance';
const COLORS = { light: '#F5F3F0', dark: '#0C0A09' } as const;

export function storedAppearance(): Appearance {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'light' || v === 'dark' ? v : 'system';
  } catch {
    return 'system';
  }
}

/** Applies light, dark or "match phone", and remembers it for the next launch (public/theme.js). */
export function applyAppearance(appearance: Appearance): void {
  const root = document.documentElement;
  try {
    if (appearance === 'system') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, appearance);
  } catch {
    // Private browsing can block storage; the choice still applies now.
  }
  const metas = document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]');
  if (appearance === 'system') {
    root.removeAttribute('data-theme');
    metas.forEach((m) => {
      const dark = m.media.includes('dark');
      m.content = dark ? COLORS.dark : COLORS.light;
    });
  } else {
    root.setAttribute('data-theme', appearance);
    metas.forEach((m) => (m.content = COLORS[appearance]));
  }
}
