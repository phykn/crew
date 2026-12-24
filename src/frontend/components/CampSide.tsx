import { useEffect, useState } from 'react';
import type { CrewMember } from '../../backend/domain/crew';
import type { Project, Session } from '../../backend/domain/records';
import { call, follow } from '../api';
import { Camp } from './Camp';
import { Legend } from './Legend';
import { t } from '../lang';
import type { View } from '../../shared';

export type CampNow = Awaited<ReturnType<typeof call<'camp.state'>>>;

// The session's record as the camp shows it: work under way, and the lines written since it last looked, to play as
// scenes. The first read for a session is only a baseline (`fresh`), so switching sessions replays none of its history
function useCampState(session: Session | null) {
  const [state, setState] = useState<(CampNow & { fresh: boolean }) | null>(null);
  useEffect(() => {
    if (!session) return setState(null);
    let after: number | undefined;
    return follow(
      () => call('camp.state', { sessionId: session.id, after }),
      (s) => {
        setState({ ...s, fresh: after === undefined });
        after = s.last;
      },
      (topic) => ['tasks', 'messages', 'members', 'runs'].includes(topic),
      session.id,
    );
  }, [session?.id]);
  return state;
}

// The camp with the crew's board over its corner; the two share one read, and only they redraw as work goes on
export function CampSide({
  members,
  project,
  session,
  view,
  onLog,
  onCard,
  onMemory,
}: {
  members: CrewMember[];
  project: Project | null;
  session: Session | null;
  view: View;
  onLog: (taskId: number) => void;
  onCard: (questionId: number) => void;
  onMemory: (memberId: number) => void;
}) {
  const state = useCampState(session);
  // The member whose dialog is open, from a row of the board or a click in the camp
  const [opened, setOpened] = useState<number | null>(null);

  // What a person is at decides where a click on them leads: the card they wait on, their task's log, or who they are
  function pick(key: string) {
    if (state?.waiting[key]) return onCard(state.waiting[key]);
    if (state?.working[key] && state.tasks[key]) return onLog(state.tasks[key]);
    setOpened(members.find((m) => m.key === key)?.id ?? null);
  }

  return (
    <section className="camp" aria-label={t('app.camp')}>
      <Camp members={members} state={state} onPick={pick} />
      {project && (
        <Legend
          members={members}
          state={state}
          open={view.legend}
          opened={opened}
          onOpened={setOpened}
          onMemory={onMemory}
        />
      )}
    </section>
  );
}
