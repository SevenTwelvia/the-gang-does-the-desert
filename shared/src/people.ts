/** Initials for avatars: first letter of the first and last names ("Dustin Hale" → "DH"). */
export function initials(firstName: string, lastName: string): string {
  const first = [...firstName.trim()][0] ?? '';
  const last = [...lastName.trim()][0] ?? '';
  const both = (first + last).toLocaleUpperCase();
  return both || '?';
}

export function fullName(p: { firstName: string; lastName: string }): string {
  return [p.firstName, p.lastName].filter(Boolean).join(' ');
}

/** Relative luminance per WCAG 2.x. */
export function luminance(hex: string): number {
  const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const [r, g, b] = rgb.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as [
    number,
    number,
    number,
  ];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** Mixes a hex colour toward a base colour: amount 1 = the colour, 0 = the base. */
export function mix(hex: string, amount: number, base: string): string {
  const p = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const a = p(hex);
  const b = p(base);
  return (
    '#' +
    a
      .map((v, i) =>
        Math.round(b[i]! + (v - b[i]!) * amount)
          .toString(16)
          .padStart(2, '0'),
      )
      .join('')
  );
}
