import type { ReactNode } from 'react';
import './Notice.css';

// One line that says something the user should know, with the way to act on it beside it
export function Notice({
  tone = 'info',
  actions,
  children,
}: {
  // info: neutral news; wait: something needs the user; bad: something failed
  tone?: 'info' | 'wait' | 'bad';
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className={`ui-notice ui-notice--${tone}`} role="status">
      <p className="ui-notice-text">{children}</p>
      {actions && <span className="ui-notice-actions">{actions}</span>}
    </div>
  );
}
