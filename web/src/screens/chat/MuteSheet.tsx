// "Chat notifications" (design/mockups/Chat-Mute.dc.html): whether this device gets
// notifications, muting the chat for a while or until turned back on, "Mentions only", and a
// link to lock-screen previews. Choices apply on Done; Cancel leaves things as they were.
// Settings (wave 2) opens this same sheet from its "Chat mute" row.

import { useId, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { ChatMute, ChatState } from '@dg/shared/client';
import { BellOff, BellRing } from 'lucide-react';
import { chatApi, chatKeys, useChatState } from '../../api/chat';
import { errorMessage } from '../../api/client';
import { usePushStatus } from '../../api/queries';
import { Sheet } from '../../components/Sheet';
import { Button, FormError, RowLink, SwitchRow } from '../../components/ui';
import { isStandalone, thisDevice } from '../../lib/platform';
import { pushState, type PushState } from '../../lib/push';
import { useMe, useNow } from '../../session';
import { PREVIEW_OPTIONS } from '../shared';
import { MUTE_CHOICES, isMuted, muteStatus, muteUntil, type MuteChoice } from './mute';

const PUSH_LINE: Record<PushState, string> = {
  on: 'Notifications are on for this device',
  off: 'Notifications are off on this device',
  blocked: 'Notifications are blocked on this device',
  'needs-install': 'Add the app to your Home Screen to get notifications',
  unsupported: 'This browser can’t show notifications',
};

function deviceLine(): string {
  const device = thisDevice().replace(/^this/, 'This');
  return isStandalone() ? `${device} · Home Screen app` : `${device} · browser`;
}

export function MuteSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const state = useChatState();
  if (!open || !state.data) return null;
  return <MuteForm current={state.data.mute} onClose={onClose} />;
}

/** Mounted fresh each time the sheet opens, so it starts from the saved settings. */
function MuteForm({ current, onClose }: { current: ChatMute; onClose: () => void }) {
  const me = useMe();
  const client = useQueryClient();
  const push = usePushStatus();
  const now = useNow(60_000);
  const name = useId();
  const [choice, setChoice] = useState<MuteChoice | 'keep' | 'off'>('keep');
  const [mentionsOnly, setMentionsOnly] = useState(current.mentionsOnly);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const until = (at: number): ChatMute['until'] =>
    choice === 'keep' ? current.until : choice === 'off' ? null : muteUntil(choice, at);
  const preview: ChatMute = { until: until(now), mentionsOnly };
  const muted = isMuted(preview, now);
  const checked: MuteChoice | null =
    choice === 'keep'
      ? current.until === 'forever'
        ? 'forever'
        : null
      : choice === 'off'
        ? null
        : choice;
  const pushNow = pushState(push.data);
  const previews =
    PREVIEW_OPTIONS.find((o) => o.value === me.lockScreenPreview)?.label ?? 'Name and text';

  const done = async () => {
    if (choice === 'keep' && mentionsOnly === current.mentionsOnly) {
      onClose();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      // "For 1 hour" counts from Done, on this phone's clock.
      const mute = await chatApi.mute({ until: until(Date.now()), mentionsOnly });
      client.setQueryData<ChatState>(chatKeys.state, (s) => (s ? { ...s, mute } : s));
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open
      onClose={onClose}
      title="Chat notifications"
      closeLabel="Cancel"
      trailing={
        <Button small onClick={() => void done()} busy={busy}>
          Done
        </Button>
      }
    >
      <div className="mute-sheet">
        <div className="card mute-device">
          {pushNow === 'on' ? (
            <BellRing size={20} aria-hidden="true" />
          ) : (
            <BellOff size={20} aria-hidden="true" />
          )}
          <span className="row-main">
            <span className="row-title">{PUSH_LINE[pushNow]}</span>
            <span className="row-sub">{deviceLine()}</span>
          </span>
        </div>

        <fieldset className="mute-choices">
          <legend className="section-title">Mute this chat</legend>
          <div className="list">
            {MUTE_CHOICES.map((c) => (
              <label key={c.value} className="row mute-choice">
                <span className="row-main">
                  <span className="row-title">{c.label}</span>
                </span>
                <input
                  type="radio"
                  name={name}
                  value={c.value}
                  checked={checked === c.value}
                  onChange={() => setChoice(c.value)}
                />
              </label>
            ))}
          </div>
          <p className="section-foot" role="status">
            {muteStatus(preview, now)}
          </p>
          {muted ? (
            <Button variant="secondary" onClick={() => setChoice('off')}>
              Unmute
            </Button>
          ) : null}
        </fieldset>

        <div className="list">
          <SwitchRow
            title="Mentions only"
            sub="Only @mentions of you notify you"
            checked={mentionsOnly}
            onChange={setMentionsOnly}
          />
        </div>
        <p className="section-foot">@mentions and @everyone still break through</p>

        <div className="list">
          <RowLink
            to="/settings"
            title="Lock-screen previews"
            sub={`${previews} · change in You & settings`}
          />
        </div>
        <FormError message={error} />
      </div>
    </Sheet>
  );
}
