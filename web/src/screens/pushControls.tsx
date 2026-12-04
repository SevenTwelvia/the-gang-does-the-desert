import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Send } from 'lucide-react';
import { api } from '../api/client';
import { keys, usePushStatus } from '../api/queries';
import { Button } from '../components/ui';
import { askPermission, pushState, turnOffPush, turnOnPush } from '../lib/push';
import { shownError } from '../session';

/** Turning notifications on and off for this device, and the "Send a test" button. */
export function usePushControls() {
  const client = useQueryClient();
  const status = usePushStatus();
  const [tested, setTested] = useState(false);
  const turnOn = useMutation({
    mutationFn: (asked: Promise<NotificationPermission>) => {
      if (!status.data) {
        asked.catch(() => undefined);
        throw new Error('Still loading. Try again in a moment.');
      }
      return turnOnPush(status.data.publicKey, asked);
    },
    onSuccess: (s) => client.setQueryData(keys.push, s),
  });
  const turnOff = useMutation({
    mutationFn: turnOffPush,
    onSuccess: (s) => client.setQueryData(keys.push, s),
  });
  const test = useMutation({
    mutationFn: () => api.post<{ sent: number }>('/api/push/test'),
    onSuccess: () => setTested(true),
    // The server forgets subscriptions the push service says are gone.
    onError: () => void client.invalidateQueries({ queryKey: keys.push }),
  });
  return {
    state: pushState(status.data),
    loading: status.isPending,
    /** Call from the tap itself. */
    turnOn: () => {
      turnOff.reset();
      turnOn.mutate(askPermission());
    },
    turnOff: () => {
      turnOn.reset();
      turnOff.mutate();
    },
    busy: turnOn.isPending || turnOff.isPending,
    error: shownError(turnOn.error) ?? shownError(turnOff.error),
    test,
    tested,
  };
}

export function PushTestButton({ controls }: { controls: ReturnType<typeof usePushControls> }) {
  const { test, tested } = controls;
  return (
    <div className="stack-sm">
      <Button
        variant="secondary"
        icon={<Send size={18} aria-hidden="true" />}
        busy={test.isPending}
        onClick={() => test.mutate()}
      >
        {tested ? 'Send another test' : 'Send a test'}
      </Button>
      <p className="hint" role="status">
        {test.error
          ? shownError(test.error)
          : tested
            ? 'Sent! It should pop up in a few seconds.'
            : 'Sends one to this device so you know it works.'}
      </p>
    </div>
  );
}
