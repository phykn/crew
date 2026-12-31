import { useEffect, useRef, useState } from 'react';
import type { Project, Session } from '../../backend/domain/records';
import { call, onNotify } from '../api';
import { t } from '../lang';
import { roleName, say } from '../locale';
import { sessionLabel } from './SessionState';
import { Button } from '../ui/Button';
import { Notice } from '../ui/Notice';
import type { Waiting } from '../workspace';
import { CloseIcon } from './Icons';

type Place = { project: Project; session: Session };

// News the list on the left cannot hold, in one line: a card in another project, or an answer in another conversation; the system tells it too while the user is in another app
export function Elsewhere({
  project,
  session,
  waiting,
  onOpen,
}: {
  project: Project | null;
  session: Session | null;
  // Every card waiting for the user, whichever project it is in
  waiting: Waiting[];
  onOpen: (place: Place, card?: Waiting) => void;
}) {
  // The last answer that came in another session, until it is opened or put away
  const [answered, setAnswered] = useState<Place | null>(null);
  const name = (p: Place) =>
    p.project.id === project?.id ? sessionLabel(p.session) : `${sessionLabel(p.session)} — ${p.project.name}`;
  const now = useRef({ session, name });
  now.current = { session, name };

  useEffect(
    () =>
      onNotify((n) => {
        void call('window.notify', {
          sessionId: n.session.id,
          questionId: n.questionId,
          title: now.current.name(n),
          body: n.say ? say(n.say) : (n.text ?? ''),
        });
        // A card is told of for as long as it waits, below
        if (n.questionId === undefined && n.session.id !== now.current.session?.id) setAnswered(n);
      }),
    [],
  );
  useEffect(() => setAnswered((a) => (a?.session.id === session?.id ? null : a)), [session?.id]);

  const cards = waiting.filter((w) => w.project.id !== project?.id);
  if (cards.length) {
    const others = new Set(cards.map((w) => w.session.id)).size - 1;
    return (
      <Notice
        tone="wait"
        actions={
          <Button size="sm" onClick={() => onOpen(cards[0], cards[0])}>
            {t('elsewhere.answer')}
          </Button>
        }
      >
        {t(others ? 'elsewhere.waitMore' : 'elsewhere.wait', { name: name(cards[0]), n: others })}
      </Notice>
    );
  }
  if (!answered) return null;
  return (
    <Notice
      actions={
        <>
          <Button size="sm" onClick={() => onOpen(answered)}>
            {t('elsewhere.open')}
          </Button>
          <Button
            variant="quiet"
            iconOnly
            aria-label={t('action.close')}
            title={t('action.close')}
            onClick={() => setAnswered(null)}
          >
            <CloseIcon />
          </Button>
        </>
      }
    >
      {t('elsewhere.answered', { name: name(answered), who: roleName('interpreter') })}
    </Notice>
  );
}
