// Where someone was before the screen they're on, so a screen opened from several places
// (Search: from Chat's header, Home or the sidebar) can offer "Back to Chat" rather than always
// going Home. The app layout notes each screen as it opens.

let current: string | null = null;
let previous: string | null = null;

const pathOf = (full: string) => full.split(/[?#]/)[0] ?? full;

/** Called as each screen opens (with its query), by the app layout. */
export function notePath(full: string): void {
  if (current !== null && pathOf(current) !== pathOf(full)) previous = current;
  current = full;
}

/** The screen before this one (with its query), or null when the app opened here. */
export function cameFrom(here: string): string | null {
  if (current !== null && pathOf(current) !== pathOf(here)) return current;
  return previous !== null && pathOf(previous) !== pathOf(here) ? previous : null;
}

const NAMES: Record<string, string> = {
  chat: 'Chat',
  money: 'Money',
  media: 'Media',
  prizes: 'Prizes',
  settings: 'Settings',
  people: 'Person',
  trips: 'Trip',
  admin: 'Members',
};

/** A back link to where someone came from: "Chat", "Money"… (Home when unknown). */
export function backTo(here: string): { to: string; label: string } {
  const from = cameFrom(here);
  if (!from) return { to: '/', label: 'Home' };
  const first = pathOf(from).split('/')[1] ?? '';
  return { to: from, label: NAMES[first] ?? 'Home' };
}
