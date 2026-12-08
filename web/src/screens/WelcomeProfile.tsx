import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { checkNickname, type Me, type PayHandles } from '@dg/shared/client';
import { ChevronDown } from 'lucide-react';
import { advanceOnboarding } from '../api/actions';
import { api } from '../api/client';
import { keys, setMe } from '../api/queries';
import { Avatar } from '../components/art';
import { Banner, Button, Field, FormError, StepProgress } from '../components/ui';
import { problemWith } from '../lib/hooks';
import { isIOS, isStandalone } from '../lib/platform';
import { shownError, useMe, useNow } from '../session';
import { PayHandlesFields, cleanHandles } from './shared';

/** Step 2 of 4: how the gang sees you. */
export function WelcomeProfile() {
  const me = useMe();
  const client = useQueryClient();
  const navigate = useNavigate();
  const now = useNow();
  const [nickname, setNickname] = useState(me.nickname);
  const [handles, setHandles] = useState<PayHandles>(me.payHandles);
  const [handlesOpen, setHandlesOpen] = useState(Object.keys(me.payHandles).length > 0);
  const [nicknameError, setNicknameError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: async (newNickname: string) => {
      if (newNickname !== me.nickname) {
        await api.put(`/api/people/${encodeURIComponent(me.id)}/nickname`, {
          nickname: newNickname,
        });
      }
      const { me: updated } = await api.patch<{ me: Me }>('/api/me', {
        payHandles: cleanHandles(handles),
      });
      return advanceOnboarding(updated, 'install');
    },
    onSuccess: (updated) => {
      setMe(client, updated);
      void client.invalidateQueries({ queryKey: keys.people });
      void navigate('/welcome/install', { state: { saved: true } });
    },
  });

  const justCreated = now - me.createdAt < 30 * 60_000;
  const preview = { ...me, nickname };

  return (
    <main className="screen">
      <StepProgress step={2} />
      {justCreated ? (
        <Banner tone="success" title="Account created">
          You’re signed in.
          {isIOS() && !isStandalone()
            ? ' On iPhone you’ll sign in once more from the Home Screen app.'
            : null}
        </Banner>
      ) : null}
      <div className="stack-sm">
        <h1 className="h1">Photo and nickname</h1>
        <p className="lede">This is how the gang sees you in the app.</p>
      </div>
      <div className="profile-preview">
        <Avatar person={preview} size={88} />
        <p className="title">{nickname.trim() || me.firstName}</p>
        <p className="footnote">Photos arrive with the Media tab. Until then, your initials.</p>
      </div>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          const checked = checkNickname(nickname);
          setNicknameError(problemWith(checked));
          if (checked.ok) save.mutate(checked.value);
        }}
      >
        <Field
          label="Nickname"
          value={nickname}
          onChange={(e) => setNickname(e.target.value)}
          autoComplete="nickname"
          error={nicknameError}
          hint="Anyone in the group can change it later — it’s tradition. Each change is posted in chat, and the history is kept."
        />
        <div className="card stack">
          <button
            type="button"
            className="disclosure"
            aria-expanded={handlesOpen}
            onClick={() => setHandlesOpen((o) => !o)}
          >
            <span className="row-main">
              <span className="row-title">
                <strong>Payment handles</strong> · optional
              </span>
              <span className="row-sub">Venmo, Cash App, PayPal, Zelle, Apple Cash</span>
            </span>
            <ChevronDown size={20} aria-hidden="true" className="disclosure-icon" />
          </button>
          {handlesOpen ? <PayHandlesFields value={handles} onChange={setHandles} /> : null}
        </div>
        <FormError message={shownError(save.error)} />
        <Button type="submit" busy={save.isPending}>
          Continue
        </Button>
        <p className="footnote center">You can change all of this later in You &amp; settings.</p>
      </form>
    </main>
  );
}
