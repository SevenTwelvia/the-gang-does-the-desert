import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Config } from './config';
import { DatabaseKeyError } from './db';
import { KeyError, masterKeyPath } from './keys';

/** The data is there, but the key that opens it is missing, damaged or the wrong one. */
export function isKeyProblem(err: unknown): err is Error {
  return err instanceof KeyError || err instanceof DatabaseKeyError;
}

function keyFileState(keysDir: string): string {
  try {
    const st = fs.statSync(masterKeyPath(keysDir));
    return `${st.ino}:${st.size}:${st.mtimeMs}`;
  } catch {
    return 'missing';
  }
}

function banner(problem: string): string {
  return [
    '================================================================',
    '  The Gang Does the Desert is locked: it can’t open its data.',
    '',
    `  ${problem}`,
    '',
    '  Restore the master key from the printed recovery sheet:',
    '    1. In TrueNAS: Apps, then this app, then Shell.',
    '    2. Type:  desert-gang restore-key "<all 14 groups from the sheet>"',
    '       (add --force at the end if it says a key already exists)',
    '  The app unlocks by itself a few seconds later.',
    '  More help: docs/SETUP.md, "Restoring the master key".',
    '================================================================',
  ].join('\n');
}

// Visitors only learn that the app is unavailable; the details are in the logs, for the owner.
const PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>Desert Gang</title>
<style>
body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;box-sizing:border-box;
font:106.25%/1.5 system-ui,-apple-system,sans-serif;background:#f5f3f0;color:#1c1917}
@media (prefers-color-scheme:dark){body{background:#0c0a09;color:#f5f5f4}}
main{max-width:28rem}
</style></head>
<body><main><h1>Desert Gang is unavailable</h1>
<p>The app can’t open its data right now. The owner can see how to fix it in the app’s logs.</p>
</main></body></html>`;

interface WaitOptions {
  log?: (message: string) => void;
  pollMs?: number;
  onListening?: (port: number) => void;
}

/**
 * Keeps the app's port answering while the key is missing or wrong, instead of exiting: a
 * stopped app has no Shell in TrueNAS, and the Shell is where the owner restores the key.
 * Resolves once the key file changes, so the app can try to unlock again.
 */
export function waitForKey(config: Config, problem: string, opts: WaitOptions = {}): Promise<void> {
  const log = opts.log ?? ((m: string) => console.error(m));
  const before = keyFileState(config.keysDir);
  log(`\n${banner(problem)}\n`);

  const server = http.createServer((req, res) => {
    const api = (req.url ?? '').startsWith('/api/');
    res.writeHead(503, {
      'content-type': api ? 'application/json' : 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'retry-after': '60',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'content-security-policy':
        "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    });
    if (req.url === '/api/health') res.end(JSON.stringify({ ok: false, locked: true }));
    else if (api) {
      res.end(
        JSON.stringify({
          error: { code: 'unavailable', message: 'The app is unavailable right now.' },
        }),
      );
    } else res.end(req.method === 'HEAD' ? undefined : PAGE);
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, config.host, () => {
      opts.onListening?.((server.address() as AddressInfo).port);
      const remind = setInterval(() => log(`\n${banner(problem)}\n`), 3600_000);
      const poll = setInterval(() => {
        if (keyFileState(config.keysDir) === before) return;
        clearInterval(poll);
        clearInterval(remind);
        log('The master key changed. Trying to unlock again.');
        server.close(() => resolve());
        server.closeAllConnections();
      }, opts.pollMs ?? 2000);
    });
  });
}
