/**
 * Owner tools for the server console (TrueNAS: Apps → the app → Shell). Run as:
 *   desert-gang <command>
 */
import { RECOVERY_CODE_HOURS, formatCode } from '@dg/shared';
import { unlock } from './boot';
import { loadConfig } from './config';
import {
  KeyError,
  fromRecoverySheet,
  readMasterKey,
  toRecoverySheet,
  writeMasterKey,
} from './keys';
import { logSecurityEvent } from './security/events';
import { getUserByUsername } from './users/repo';
import { hmac, newId, readableCode } from './util/crypto';
import { deriveKeys } from './keys';

const HELP = `Desert Gang server tools

  desert-gang recovery-sheet          Print the master key as a recovery sheet.
  desert-gang restore-key <code>      Put back the master key from a recovery sheet
                                      (all 14 groups, spaces are fine). Add --force
                                      to replace an existing key file.
  desert-gang recovery-code <user>    Make a one-time recovery code for a username
                                      (for when nobody else can, e.g. the only admin).
  desert-gang blocked                 List blocked addresses.
  desert-gang unblock <address|--all> Unblock an address (or all of them).
`;

function out(s: string): void {
  process.stdout.write(`${s}\n`);
}

function main(argv: string[]): number {
  const [command, ...args] = argv;
  const config = loadConfig();
  switch (command) {
    case 'recovery-sheet': {
      const key = readMasterKey(config.keysDir);
      if (!key)
        throw new KeyError(`No master key in ${config.keysDir} yet. Start the app once first.`);
      const { groups } = toRecoverySheet(key);
      out('\nThe Gang Does the Desert: master key recovery sheet\n');
      out(
        'Keep this on paper in a safe place. Anyone with it and a copy of the data can read everything.\n',
      );
      for (let i = 0; i < groups.length; i += 7) out(`    ${groups.slice(i, i + 7).join('  ')}`);
      out('\nTo restore: desert-gang restore-key "<all 14 groups>"\n');
      return 0;
    }
    case 'restore-key': {
      const force = args.includes('--force');
      const text = args.filter((a) => a !== '--force').join('');
      if (!text)
        throw new KeyError('Type the 14 groups from the recovery sheet after restore-key.');
      writeMasterKey(config.keysDir, fromRecoverySheet(text), { overwrite: force });
      out(
        `Master key restored to ${config.keysDir}. If the app was waiting for it, it unlocks in a few seconds; otherwise restart the app.`,
      );
      return 0;
    }
    case 'recovery-code': {
      const username = (args[0] ?? '').trim().toLowerCase();
      if (!username) throw new Error('Which username? desert-gang recovery-code <username>');
      const { db, masterKey } = unlock(config);
      try {
        const user = getUserByUsername(db, username);
        if (!user || user.status !== 'active')
          throw new Error(`No active person with the username "${username}".`);
        const now = Date.now();
        const code = readableCode(8);
        db.prepare(
          'UPDATE recovery_codes SET revoked_at = ? WHERE user_id = ? AND used_at IS NULL AND revoked_at IS NULL',
        ).run(now, user.id);
        db.prepare(
          'INSERT INTO recovery_codes (id, user_id, code_hash, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
        ).run(
          newId(),
          user.id,
          hmac(deriveKeys(masterKey).tokens, `recovery:${code}`),
          user.id,
          now,
          now + RECOVERY_CODE_HOURS * 3600_000,
        );
        logSecurityEvent(
          db,
          { type: 'recovery_issued', userId: user.id, data: { from: 'server console' } },
          now,
        );
        out(`\nRecovery code for ${user.nickname} (${username}): ${formatCode(code)}`);
        out(
          `It works once, for ${RECOVERY_CODE_HOURS} hours. Type it in the app under "Use a recovery code".\n`,
        );
      } finally {
        db.close();
      }
      return 0;
    }
    case 'blocked':
    case 'unblock': {
      const { db } = unlock(config);
      try {
        const now = Date.now();
        if (command === 'unblock') {
          const target = args[0];
          if (!target) throw new Error('Which address? desert-gang unblock <address> (or --all)');
          const r =
            target === '--all'
              ? db
                  .prepare('UPDATE blocked_addresses SET expires_at = ? WHERE expires_at > ?')
                  .run(now, now)
              : db
                  .prepare(
                    'UPDATE blocked_addresses SET expires_at = ? WHERE address = ? AND expires_at > ?',
                  )
                  .run(now, target, now);
          out(r.changes ? `Unblocked ${r.changes} address(es).` : 'Nothing to unblock.');
        }
        const rows = db
          .prepare(
            'SELECT address, reason, expires_at FROM blocked_addresses WHERE expires_at > ? ORDER BY blocked_at DESC',
          )
          .all(now) as { address: string; reason: string; expires_at: number }[];
        out(rows.length ? 'Blocked now:' : 'No addresses are blocked.');
        for (const r of rows)
          out(`  ${r.address}  ${r.reason}, until ${new Date(r.expires_at).toLocaleString()}`);
      } finally {
        db.close();
      }
      return 0;
    }
    default:
      out(HELP);
      return command && command !== 'help' ? 1 : 0;
  }
}

try {
  process.umask(0o077);
  process.exit(main(process.argv.slice(2)));
} catch (err) {
  process.stderr.write(`${(err as Error).message}\n`);
  process.exit(1);
}
