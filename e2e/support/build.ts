import { execSync } from 'node:child_process';
import { repoRoot } from './app';

/**
 * Builds the web app and the server before the tests, so they run what ships.
 * E2E_SKIP_BUILD=1 skips it, when the build is already fresh.
 */
export default function build(): void {
  if (process.env.E2E_SKIP_BUILD) return;
  execSync('npm run build', { cwd: repoRoot, stdio: 'inherit' });
}
