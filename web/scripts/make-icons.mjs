// Draws the app icon ("A, sun over dunes") into the sizes phones and browsers ask for.
// Run after changing the art: npm run icons -w web. The results are committed.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const out = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'icons');

const defs = `<defs>
<linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2E3170"/><stop offset="0.42" stop-color="#9E5A8C"/><stop offset="0.66" stop-color="#F59A62"/><stop offset="0.8" stop-color="#FFC27A"/></linearGradient>
<radialGradient id="glow" cx="0.5" cy="0.5" r="0.5"><stop offset="0" stop-color="#FFE7B8" stop-opacity="0.9"/><stop offset="1" stop-color="#FFB46E" stop-opacity="0"/></radialGradient>
<clipPath id="round"><rect width="100" height="100" rx="22"/></clipPath>
</defs>`;

const backDune =
  '<path d="M0 63 C 18 55, 32 54, 47 61 S 80 69, 100 57 L 100 100 L 0 100 Z" fill="#D9784C"/>';
const frontDune =
  '<path d="M0 79 C 22 67, 40 66, 58 75 S 86 85, 100 75 L 100 100 L 0 100 Z" fill="#9B4523"/>';
const ridge =
  '<path d="M0 79 C 22 67, 40 66, 58 75" fill="none" stroke="#FFD39A" stroke-width="1.3" stroke-linecap="round"/>';

/** Small sizes drop the glow and the ridge highlight so the shapes stay crisp. */
function art(detail) {
  return [
    '<rect width="100" height="100" fill="url(#sky)"/>',
    detail ? '<circle cx="50" cy="60" r="30" fill="url(#glow)"/>' : '',
    '<circle cx="50" cy="60" r="17" fill="#FFF3DA"/>',
    backDune,
    frontDune,
    detail ? ridge : '',
  ].join('');
}

const svg = (body) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">${defs}${body}</svg>\n`;

const full = svg(art(true));
const small = svg(`<g clip-path="url(#round)">${art(false)}</g>`);
// Android shows the notification badge as a white silhouette.
const badge = svg(
  '<circle cx="50" cy="38" r="18" fill="#fff"/><path d="M4 72 C 24 60, 42 60, 58 68 S 84 78, 96 68 L 96 92 L 4 92 Z" fill="#fff"/>',
);

const pngs = [
  ['icon-192.png', full, 192],
  ['icon-512.png', full, 512],
  // The sun sits inside the maskable safe zone, so the same full-bleed art works.
  ['icon-maskable-512.png', full, 512],
  ['apple-touch-icon.png', full, 180],
  ['favicon-32.png', small, 32],
  ['badge-96.png', badge, 96],
];

await fs.mkdir(out, { recursive: true });
await fs.writeFile(path.join(out, 'icon.svg'), full);
await fs.writeFile(path.join(out, 'favicon.svg'), small);

const browser = await chromium.launch();
const page = await browser.newPage({ deviceScaleFactor: 1 });
for (const [name, markup, size] of pngs) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(
    `<style>html,body{margin:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}</style>${markup}`,
  );
  await page.screenshot({
    path: path.join(out, name),
    omitBackground: true,
    clip: { x: 0, y: 0, width: size, height: size },
  });
}
await browser.close();
console.log(`Icons written to ${path.relative(process.cwd(), out)}`);
