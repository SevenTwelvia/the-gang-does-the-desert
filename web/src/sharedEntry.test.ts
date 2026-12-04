import { describe, expect, it } from 'vitest';

// The shared package's sources, as text.
const sources = import.meta.glob<string>('../../shared/src/**/*.ts', {
  query: '?raw',
  import: 'default',
  eager: true,
});
const byPath = new Map(
  Object.entries(sources).map(([key, text]) => [
    new URL(key, 'file:///app/web/src/').pathname,
    text,
  ]),
);

/** The packages a shared module pulls into a bundle, following its own imports. */
function packagesReachedFrom(entry: string): { files: string[]; packages: string[] } {
  const seen = new Set<string>();
  const packages = new Set<string>();
  const visit = (path: string) => {
    if (seen.has(path)) return;
    const text = byPath.get(path);
    if (text === undefined) throw new Error(`Missing ${path}`);
    seen.add(path);
    // Type-only imports are erased from the bundle, so they don't count.
    for (const m of text.matchAll(/^(?:import|export)(?! type)[^;]*?from '([^']+)'/gms)) {
      const spec = m[1]!;
      if (spec.startsWith('.')) visit(new URL(`${spec}.ts`, `file://${path}`).pathname);
      else packages.add(spec);
    }
  };
  visit(`/app/shared/src/${entry}`);
  return { files: [...seen].map((p) => p.split('/').pop()!), packages: [...packages] };
}

describe('the shared code the app downloads (@dg/shared/client)', () => {
  it('leaves zod out, so the app stays small', () => {
    const { files, packages } = packagesReachedFrom('client.ts');
    expect(files).toContain('validate.ts');
    expect(packages).toEqual([]);
  });

  it('is checked by a scan that does see zod in the server’s entry point', () => {
    expect(packagesReachedFrom('index.ts').packages).toContain('zod');
  });
});
