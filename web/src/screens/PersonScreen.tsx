import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  PAY_APPS,
  PAY_APP_LABELS,
  fullName,
  checkNickname,
  type PayApp,
  type PersonProfile,
} from '@dg/shared/client';
import { ChevronRight, Copy, Crown } from 'lucide-react';
import { api } from '../api/client';
import { keys, usePerson } from '../api/queries';
import { Avatar } from '../components/art';
import { Sheet } from '../components/Sheet';
import { Button, Field, FormError, NavBar, Row, Section, Spinner } from '../components/ui';
import { formatDate, formatMonthYear, listNames } from '../lib/format';
import { problemWith } from '../lib/hooks';
import { shownError, useMe, useNow, useToast } from '../session';
import { possessive } from './chat/system';
import { NotFound } from './NotFound';
import { trophyText } from './prizes/elsewhere';
import { withTrip } from './prizes/parts';
import { roleLine } from './shared';

/** Zelle and Apple Cash handles are phone numbers or emails: shown partly hidden. */
export function maskHandle(app: PayApp, value: string): string {
  if (app !== 'zelle' && app !== 'applecash') {
    if (app === 'venmo') return `@${value}`;
    if (app === 'cashapp') return `$${value}`;
    return value;
  }
  const at = value.indexOf('@');
  if (at > 0) return `${value[0]}•••${value.slice(at)}`;
  const digits = value.replace(/\D/g, '');
  return digits.length >= 4 ? `•••-${digits.slice(-4)}` : '•••';
}

/** The automatic chat post a nickname change makes (as the chat words it). */
export function nicknamePostText(
  by: { id: string; nickname: string },
  person: { id: string; nickname: string },
  next: string,
): string {
  return by.id === person.id
    ? `${by.nickname} changed their nickname to ${next}`
    : `${by.nickname} changed ${possessive(person.nickname)} nickname to ${next}`;
}

function NicknameSheet({ person, onClose }: { person: PersonProfile; onClose: () => void }) {
  const me = useMe();
  const client = useQueryClient();
  const toast = useToast();
  const now = useNow();
  const [nickname, setNickname] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const latest = person.nicknameHistory[0];
  const save = useMutation({
    mutationFn: (value: string) =>
      api.put<{ person: PersonProfile }>(`/api/people/${encodeURIComponent(person.id)}/nickname`, {
        nickname: value,
      }),
    onSuccess: (r) => {
      client.setQueryData(keys.person(person.id), r.person);
      void client.invalidateQueries({ queryKey: keys.people });
      if (person.id === me.id) void client.invalidateQueries({ queryKey: keys.bootstrap });
      toast(`${person.nickname} is now ${r.person.nickname}. Posted in chat.`);
      onClose();
    },
  });
  const setBy = latest?.changedBy
    ? `set by ${latest.changedBy.id === me.id ? 'you' : latest.changedBy.nickname}, ${formatMonthYear(latest.createdAt)}`
    : `since ${formatDate(person.joinedAt, now)}`;
  return (
    <Sheet open onClose={onClose} title="Change nickname">
      <div className="profile-card">
        <Avatar person={person} size={48} />
        <div className="row-main">
          <span className="title">{person.nickname}</span>
          <span className="row-sub">Current nickname · {setBy}</span>
        </div>
      </div>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          const checked = checkNickname(nickname);
          setProblem(problemWith(checked));
          if (checked.ok) save.mutate(checked.value);
        }}
      >
        <Field
          label="New nickname"
          value={nickname}
          onChange={(e) => setNickname(e.target.value)}
          hint={`Was “${person.nickname}”`}
          autoComplete="off"
        />
        {nickname.trim() && nickname.trim() !== person.nickname ? (
          <p className="nickname-preview">
            <span className="nickname-preview-label">Posted in chat</span>
            <span>{nicknamePostText(me, person, nickname.trim())}</span>
          </p>
        ) : null}
        <p className="footnote">
          Anyone can change anyone’s nickname. Everyone sees it in chat and the history is kept.
        </p>
        <FormError message={problem ?? shownError(save.error)} />
        <Button type="submit" busy={save.isPending} disabled={!nickname.trim()}>
          Save
        </Button>
      </form>
    </Sheet>
  );
}

export function PersonScreen() {
  const { id = '' } = useParams();
  const me = useMe();
  const now = useNow();
  const toast = useToast();
  const query = usePerson(id);
  const [revealed, setRevealed] = useState(false);
  const [editing, setEditing] = useState(false);

  if (query.isPending) {
    return (
      <div className="page">
        <NavBar back={{ to: '/', label: 'Home' }} />
        <Spinner />
      </div>
    );
  }
  const p = query.data;
  if (!p) return <NotFound />;

  const isMe = p.id === me.id;
  const canRename = p.status === 'active' && (me.kind === 'member' || isMe);
  const handles = PAY_APPS.filter((app) => p.payHandles[app]);
  const missing = PAY_APPS.filter((app) => !p.payHandles[app]).map((a) => PAY_APP_LABELS[a]);

  return (
    <div className="page">
      <NavBar back={{ to: '/', label: 'Home' }} title={p.nickname} heading={false} />
      <div className="person-head">
        <Avatar person={p} size={96} />
        <h1 className="large-title">{p.nickname}</h1>
        {p.reigning.length ? (
          <div className="pzx-flair-wrap">
            {p.reigning.map((r) => (
              <span key={r.title} className="pzx-flair">
                <Crown size={14} aria-hidden="true" />
                {r.title}
              </span>
            ))}
            {/* Every crown is from the latest ceremony, so they all reign until the same one. */}
            <span className="footnote muted">{p.reigning[0]?.until}</span>
          </div>
        ) : null}
        <p className="muted">
          {roleLine(p)} · joined {formatDate(p.joinedAt, now)}
        </p>
      </div>

      <div className="list">
        <Row
          title="Real name"
          trailing={
            isMe || revealed ? (
              <span className="row-value">{fullName(p)}</span>
            ) : (
              <button type="button" className="reveal" onClick={() => setRevealed(true)}>
                Tap to show
              </button>
            )
          }
        />
      </div>

      <dl className="stat-row" aria-label="Stats across all trips in the app">
        <div>
          <dt>{p.uploads === 1 ? 'upload' : 'uploads'}</dt>
          <dd>{p.uploads.toLocaleString('en-US')}</dd>
        </div>
        <div>
          <dt>{p.votesCast === 1 ? 'vote cast' : 'votes cast'}</dt>
          <dd>{p.votesCast.toLocaleString('en-US')}</dd>
        </div>
      </dl>

      <Section
        title="Trophies"
        aside={
          <Link to="/prizes/hall" className="card-link">
            Hall of Fame <ChevronRight size={16} aria-hidden="true" />
          </Link>
        }
      >
        {p.trophies.length ? (
          <div role="group" aria-label="Trophy case" className="pzx-trophies">
            {p.trophies.map((t) => {
              const text = trophyText(t, p.reigning[0] ?? null);
              return (
                <Link
                  key={`${t.tripId}:${t.categoryId}`}
                  to={withTrip('/prizes/hall', t.tripId)}
                  className="pzx-trophy"
                  aria-label={text.label}
                >
                  <span className="pzx-trophy-top">
                    <span className="pz-emoji" aria-hidden="true">
                      {t.emoji}
                    </span>
                    {t.reigning ? (
                      <span className="pzx-trophy-tag">Reigning</span>
                    ) : t.loser ? (
                      <span className="pz-tag">Loser award</span>
                    ) : null}
                  </span>
                  <span className="pzx-trophy-name">{text.title}</span>
                  <span className="footnote muted">{text.sub}</span>
                </Link>
              );
            })}
          </div>
        ) : (
          <p className="callout muted">
            {isMe ? 'No trophies yet. Plenty of time to start a rivalry.' : 'No trophies yet.'}
          </p>
        )}
      </Section>

      <Section title="Payment handles" foot="Money’s Pay buttons use these.">
        <div className="list">
          {handles.length ? (
            handles.map((app) => (
              <Row
                key={app}
                title={PAY_APP_LABELS[app]}
                sub={maskHandle(app, p.payHandles[app] ?? '')}
                trailing={
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={`Copy ${PAY_APP_LABELS[app]} handle`}
                    onClick={() =>
                      void navigator.clipboard
                        .writeText(p.payHandles[app] ?? '')
                        .then(() => toast('Copied'))
                        .catch(() => toast('Couldn’t copy'))
                    }
                  >
                    <Copy size={18} aria-hidden="true" />
                  </button>
                }
              />
            ))
          ) : (
            <Row title="None added yet" />
          )}
        </div>
        {handles.length && missing.length ? (
          <p className="section-foot">No {listNames(missing).replace(/ and /, ' or ')} added</p>
        ) : null}
      </Section>

      <Section
        title="Nickname history"
        aside={
          canRename ? (
            <Button
              small
              variant="secondary"
              aria-label="Change nickname"
              onClick={() => setEditing(true)}
            >
              Change
            </Button>
          ) : null
        }
        foot="Anyone can change it; each change is posted in chat."
      >
        <div className="list">
          {p.nicknameHistory.map((c, i) => (
            <Row
              key={c.id}
              leading={c.changedBy ? <Avatar person={c.changedBy} size={32} /> : null}
              title={c.newNickname}
              sub={
                c.oldNickname === null
                  ? 'At setup'
                  : `Set by ${c.changedBy ? (c.changedBy.id === me.id ? 'you' : c.changedBy.nickname) : 'someone who left'} · ${formatMonthYear(c.createdAt)}`
              }
              value={i === 0 ? 'Now' : undefined}
            />
          ))}
        </div>
      </Section>
      {editing ? <NicknameSheet person={p} onClose={() => setEditing(false)} /> : null}
    </div>
  );
}
