import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { AppNotification } from '@dg/shared/client';
import { api } from '../../api/client';
import { mediaKeys, useMediaAlerts } from '../../api/media';
import { LinkAlertCard } from '../../components/AlertCard';
import { mediaAlertCards } from '../../lib/alerts';
import { useMe, useNow } from '../../session';

/**
 * Unread Media alerts (a comment on your photo, a tag, a take-down) at the top of Media, so people
 * without push still see them (requirements §12). Opening one, or its X, marks it read; muting
 * Media hides them.
 */
export function MediaAlerts() {
  const me = useMe();
  const now = useNow();
  const client = useQueryClient();
  const list = useMediaAlerts({ enabled: me.notify.media });
  const markRead = useMutation({
    mutationFn: (ids: string[]) =>
      api.post<{ notifications: AppNotification[] }>('/api/notifications/read?kind=media', { ids }),
    // It goes at once; the list is fetched again afterwards, so quick taps can't undo each other.
    onMutate: async (ids) => {
      await client.cancelQueries({ queryKey: mediaKeys.alerts, exact: true });
      client.setQueryData<AppNotification[]>(mediaKeys.alerts, (l) =>
        l?.map((x) => (ids.includes(x.id) ? { ...x, readAt: x.readAt ?? Date.now() } : x)),
      );
    },
    onSettled: () => client.invalidateQueries({ queryKey: mediaKeys.alerts, exact: true }),
  });
  const cards = me.notify.media ? mediaAlertCards(list.data ?? []) : [];
  if (!cards.length) return null;
  return (
    <section className="stack-sm media-alerts" aria-label="Media alerts">
      {cards.map(({ n, ids }) => (
        <LinkAlertCard key={n.id} n={n} now={now} onDone={() => markRead.mutate(ids)} />
      ))}
    </section>
  );
}
