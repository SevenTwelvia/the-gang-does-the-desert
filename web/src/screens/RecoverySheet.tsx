import { useMutation } from '@tanstack/react-query';
import { APP_NAME, type RecoverySheet as Sheet } from '@dg/shared/client';
import { EyeOff, Printer } from 'lucide-react';
import { api } from '../api/client';
import { Banner, Button, FormError, NavBar } from '../components/ui';
import { formatDate } from '../lib/format';
import { shownError, useMe, useNow, useRecentAuth } from '../session';
import { NotFound } from './NotFound';

/** The owner prints the master key, the only way back in if the NAS loses its copy. */
export function RecoverySheet() {
  const me = useMe();
  const now = useNow();
  const withRecentAuth = useRecentAuth();
  const load = useMutation({
    mutationFn: () => withRecentAuth(() => api.get<Sheet>('/api/admin/recovery-sheet')),
  });
  if (!me.isOwner) return <NotFound />;
  const sheet = load.data;

  return (
    <div className="page">
      <NavBar back={{ to: '/settings/admin', label: 'Admin' }} title="Recovery sheet" />
      <div className="stack no-print">
        <p>
          A master key protects all of the app’s data. The NAS keeps it in a separate folder from
          the data, and unlocks the app with it on every start.
        </p>
        <p>
          If that copy is ever lost (a failed disk, a reinstall), this sheet is the only way back
          in. Print it and keep it somewhere safe, and give a copy to one trusted friend.
        </p>
        <Banner tone="warning" title="Keep it on paper">
          Anyone with this sheet and a copy of the data can read everything. Don’t photograph it,
          email it or save it to the cloud.
        </Banner>
      </div>
      {sheet ? (
        <>
          <section className="card print-sheet" aria-label="Recovery sheet">
            <div>
              <p className="title">{APP_NAME}: master key</p>
              <p className="footnote">
                Made {formatDate(sheet.createdAt || now, now)} · keep private · 14 groups
              </p>
            </div>
            <ol className="key-groups">
              {sheet.groups.map((g, i) => (
                <li key={i}>{g}</li>
              ))}
            </ol>
            <p className="footnote">
              To restore it, open a shell for the app on the NAS and run:{' '}
              <span className="mono">desert-gang restore-key "{sheet.groups.join(' ')}"</span>, then
              restart the app. The last group is a check: typos are caught.
            </p>
          </section>
          <div className="cluster no-print">
            <Button icon={<Printer size={20} aria-hidden="true" />} onClick={() => window.print()}>
              Print
            </Button>
            <Button
              variant="quiet"
              icon={<EyeOff size={20} aria-hidden="true" />}
              onClick={() => load.reset()}
            >
              Hide
            </Button>
          </div>
        </>
      ) : (
        <Button busy={load.isPending} onClick={() => load.mutate()} className="no-print">
          Show the recovery sheet
        </Button>
      )}
      <FormError message={shownError(load.error)} />
    </div>
  );
}
