import { Compass } from 'lucide-react';
import { ButtonLink } from '../components/ui';

export function NotFound() {
  return (
    <div className="page page-top">
      <div className="card empty">
        <span className="empty-icon">
          <Compass size={30} aria-hidden="true" />
        </span>
        <h1 className="section-title">Nothing out here</h1>
        <p className="lede">This screen doesn’t exist, or you can’t see it.</p>
        <ButtonLink to="/" variant="secondary" small>
          Back to Home
        </ButtonLink>
      </div>
    </div>
  );
}
