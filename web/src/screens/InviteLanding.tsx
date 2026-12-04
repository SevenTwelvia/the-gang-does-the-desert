import { Link, useParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { APP_NAME, INVITE_TOKEN_PATTERN, type InvitePreview } from '@dg/shared/client';
import { api } from '../api/client';
import { useBootstrap } from '../api/queries';
import { AppIcon, Avatar, CoverArt } from '../components/art';
import { ButtonLink, Spinner } from '../components/ui';
import { formatDate } from '../lib/format';
import { useNow } from '../session';
import { InsecureBanner } from './shared';

/** Where an invite link lands: who invited you, and "Get started". */
export function InviteLanding() {
  const { token = '' } = useParams();
  const boot = useBootstrap().data;
  const now = useNow();
  const wellFormed = INVITE_TOKEN_PATTERN.test(token);
  const signedIn = !!boot?.me;
  const preview = useQuery({
    queryKey: ['invite', token],
    queryFn: () => api.get<InvitePreview>(`/api/invites/${encodeURIComponent(token)}`),
    enabled: wellFormed && !signedIn,
    retry: false,
    staleTime: Infinity,
  });

  if (signedIn) {
    return (
      <main className="screen">
        <div className="screen-hero">
          <AppIcon size={88} />
          <h1 className="h1">You’re already in</h1>
          <p className="lede">
            You’re signed in as {boot?.me?.nickname}. This invite link is for someone new: send it
            to them.
          </p>
        </div>
        <ButtonLink to="/">Open the app</ButtonLink>
      </main>
    );
  }

  if (wellFormed && preview.isPending) {
    return (
      <main className="screen">
        <Spinner label="Checking the invite" />
      </main>
    );
  }

  const invite = preview.data;
  if (!wellFormed || !invite?.valid) {
    return (
      <main className="screen">
        <div className="screen-hero">
          <AppIcon size={88} />
          <h1 className="h1">This invite doesn’t work</h1>
          <p className="lede">
            {preview.error
              ? 'We couldn’t check this invite. Check your connection and try again.'
              : 'This invite has expired or was already used. Ask an admin for a new one.'}
          </p>
        </div>
        <p className="footnote center">
          Already in the gang? <Link to="/sign-in">Sign in</Link>
        </p>
      </main>
    );
  }

  const inviter = invite.invitedBy;
  return (
    <main className="screen">
      <div className="invite-cover">
        <CoverArt />
        <div className="invite-cover-text">
          <span className="cover-name">{APP_NAME}</span>
        </div>
      </div>
      {boot && !boot.secureContext ? <InsecureBanner /> : null}
      <div className="stack">
        {inviter ? (
          <div className="cluster">
            <Avatar person={inviter} size={44} />
            <h1 className="title">
              {inviter.nickname} invited you to {APP_NAME}
            </h1>
          </div>
        ) : (
          <h1 className="title">You’re invited to {APP_NAME}</h1>
        )}
        <p>Our private app for the yearly desert trip: plans, money, photos, chat and prizes.</p>
        {invite.kind === 'guest' ? (
          <p className="banner banner-info">You’re invited as a guest for this year’s trip.</p>
        ) : null}
        {invite.expiresAt ? (
          <p className="footnote">
            Single-use invite · expires {formatDate(invite.expiresAt, now)}
          </p>
        ) : null}
      </div>
      <div className="screen-footer">
        <ButtonLink to={`/i/${encodeURIComponent(token)}/account`}>Get started</ButtonLink>
        <p className="footnote center">
          No app store needed. You’ll add Desert Gang to your Home Screen after you sign up.
        </p>
        <p className="footnote center">
          Already in the gang? <Link to="/sign-in">Sign in</Link>
        </p>
      </div>
    </main>
  );
}
