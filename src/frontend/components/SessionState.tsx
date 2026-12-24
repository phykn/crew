import type { ListedSession, Session } from '../../backend/domain/records';
import { t } from '../lang';
import { clock, when } from '../time';
import { Badge } from '../ui/Badge';

// Named after the first thing asked in it; until then, by when it was opened
export function sessionLabel(s: Session) {
  if (s.title) return s.title;
  const d = new Date(s.createdAt);
  return t('session.new', { date: `${d.getMonth() + 1}/${d.getDate()} ${clock(s.createdAt)}` });
}

// An open list keeps the order it opened in, so no row moves away from under the pointer; a session made since goes first
export const inOrder = <T,>(list: T[], id: (row: T) => number, order: number[]) =>
  [...list].sort((a, b) => order.indexOf(id(a)) - order.indexOf(id(b)));

// What a session is at, and when something was last said in it, as every list of sessions shows it
export function SessionState({ session }: { session: ListedSession }) {
  return (
    <span className="session-state">
      {session.state && (
        <Badge tone={session.state === 'waiting' ? 'wait' : 'ok'}>{t(`session.${session.state}`)}</Badge>
      )}
      <time dateTime={session.lastAt}>{when(session.lastAt)}</time>
    </span>
  );
}
