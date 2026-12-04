import { formatCode, normalizeCode } from '@dg/shared';
import type { DB } from '../db';
import { countUsers } from '../users/repo';
import { readableCode, safeEqual } from '../util/crypto';

/**
 * First-run setup (requirements §12): a fresh install prints a one-time setup code in the
 * logs (or takes SETUP_CODE from the environment). The first person to enter it becomes the
 * owner and only admin, so nobody can claim an empty install that's already online.
 */
export class SetupGate {
  private done: boolean;
  /** Shown in the logs while setup is pending. A new one is made on each start. */
  readonly code: string | null;

  constructor(
    private readonly db: DB,
    configured: string | null,
    print: (code: string, fromEnv: boolean) => void,
  ) {
    this.done = countUsers(db) > 0;
    if (this.done) {
      this.code = null;
      return;
    }
    this.code = configured ?? formatCode(readableCode(12));
    print(this.code, !!configured);
  }

  get required(): boolean {
    if (!this.done && countUsers(this.db) > 0) this.done = true;
    return !this.done;
  }

  matches(typed: string): boolean {
    if (!this.required || !this.code) return false;
    return safeEqual(normalizeCode(typed), normalizeCode(this.code));
  }

  complete(): void {
    this.done = true;
  }
}

export function setupBanner(code: string, fromEnv: boolean): string {
  const line = '='.repeat(64);
  return [
    '',
    line,
    '  The Gang Does the Desert: first-run setup',
    '',
    '  Open the app in your browser and enter this setup code:',
    '',
    `        ${code}`,
    '',
    fromEnv
      ? '  (It comes from the SETUP_CODE setting.)'
      : '  (A new code is made each time the app starts until setup is done.)',
    '  The first person to enter it becomes the owner and admin.',
    line,
    '',
  ].join('\n');
}
