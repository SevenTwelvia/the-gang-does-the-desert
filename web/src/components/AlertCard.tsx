import { ChevronRight, X } from 'lucide-react';
import { Link } from 'react-router';
import type { AppNotification } from '@dg/shared/client';
import { alertLink, alertText } from '../lib/alerts';
import { formatAgo } from '../lib/format';
import { Banner } from './ui';

/**
 * An alert as it was sent, for people who may not have push (money alerts on Home, Media alerts
 * on Media): when it came, and the way to what it's about. Opening it, or the X, marks it read.
 */
export function LinkAlertCard({
  n,
  now,
  onDone,
}: {
  n: AppNotification;
  now: number;
  onDone: () => void;
}) {
  const { title, body } = alertText(n, now);
  const to = alertLink(n);
  return (
    <Banner
      tone="info"
      title={title}
      action={
        <button
          type="button"
          className="icon-button"
          onClick={onDone}
          aria-label={`Dismiss: ${title}`}
        >
          <X size={20} aria-hidden="true" />
        </button>
      }
    >
      <p>{body}</p>
      <div className="banner-foot">
        <span className="footnote">{formatAgo(n.createdAt, now)}</span>
        {to ? (
          <Link
            to={to}
            className="card-link banner-link"
            aria-label={`Open: ${title}`}
            onClick={onDone}
          >
            Open <ChevronRight size={16} aria-hidden="true" />
          </Link>
        ) : null}
      </div>
    </Banner>
  );
}
