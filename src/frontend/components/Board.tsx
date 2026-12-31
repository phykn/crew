import { type ReactNode, useState } from 'react';
import type { Board as Tasks, BoardTask } from '../../backend/app/talk';
import type { CrewMember } from '../../backend/domain/crew';
import type { ListedSession, Project, Session } from '../../backend/domain/records';
import { ACTIVE } from '../../shared';
import { t } from '../lang';
import { say } from '../locale';
import { when } from '../time';
import { Button } from '../ui/Button';
import { Steps } from '../ui/Steps';
import { TabIcon } from './Icons';
import { sessionLabel } from './SessionState';
import { pill, reason, type Seen, useSeen, Workers } from './TaskCard';

// How many finished tasks show before the user asks for more
const DONE = 8;

// What waits on the user, what is at work, and what is over: a task that stopped or failed waits until it is put away
const waits = (task: BoardTask) => !!task.card || (['stopped', 'failed'].includes(task.status) && !task.dismissed);
const works = (task: BoardTask) => !waits(task) && (ACTIVE.includes(task.status) || task.status === 'stopping');

// The first screen: every task of the project by what it asks of the user, with the way to the lead over them
export function Board({
  board,
  project,
  session,
  sessions,
  members,
  taskId,
  leading,
  onTask,
  onLead,
  children,
}: {
  board: Tasks | null;
  project: Project | null;
  session: Session | null;
  sessions: ListedSession[];
  members: CrewMember[];
  // The task whose window is open
  taskId: number | null;
  // The conversation with the lead is what the panel shows
  leading: boolean;
  onTask: (taskId: number) => void;
  onLead: (sessionId?: number, questionId?: number) => void;
  // The pickers of project and session, over the list
  children: ReactNode;
}) {
  const seen = useSeen();
  const [all, setAll] = useState(false);
  const tasks = board?.tasks ?? [];
  const waiting = tasks.filter(waits);
  const working = tasks.filter(works);
  const over = tasks.filter((task) => !waits(task) && !works(task));
  // Which conversation something came from, when it is not the one that is open
  const from = (sessionId: number) => {
    const other = sessionId !== session?.id && sessions.find((s) => s.id === sessionId);
    return other ? sessionLabel(other) : null;
  };
  const row = (task: BoardTask) => (
    <TaskRow
      key={task.id}
      task={task}
      members={members}
      seen={seen}
      from={from(task.sessionId)}
      open={task.id === taskId}
      onOpen={() => onTask(task.id)}
    />
  );
  return (
    <nav className="board" aria-label={t('board.title')}>
      {children}
      {project && (
        <>
          <div className="board-lead" data-open={leading || undefined}>
            <Button variant="row" size="md" aria-current={leading || undefined} onClick={() => onLead()}>
              <TabIcon tab="chat" />
              {t('board.lead')}
            </Button>
          </div>
          <div className="board-list">
            {board && !tasks.length && !board.cards.length && <p className="board-empty">{t('board.empty')}</p>}
            <Group name={t('board.waiting')} n={waiting.length + (board?.cards.length ?? 0)} tone="wait">
              {board?.cards.map((card) => (
                <li key={`card-${card.id}`} className="board-item">
                  <Button
                    variant="row"
                    size="md"
                    className="board-row"
                    aria-label={t('board.open', { title: t('board.leadAsks'), state: t('task.needsAnswer') })}
                    onClick={() => onLead(card.sessionId, card.id)}
                  >
                    <span className="board-head">
                      <span className="board-name">{t('board.leadAsks')}</span>
                      <span className="task-pill" data-tone="wait">
                        {t('task.needsAnswer')}
                      </span>
                    </span>
                    <span className="board-note">{say(card.say)}</span>
                    <From name={from(card.sessionId)} />
                  </Button>
                </li>
              ))}
              {waiting.map(row)}
            </Group>
            <Group name={t('board.working')} n={working.length}>
              {working.map(row)}
            </Group>
            <Group name={t('board.done')} n={over.length}>
              {(all ? over : over.slice(0, DONE)).map(row)}
              {!all && over.length > DONE && (
                <li>
                  <Button variant="link" size="sm" className="board-more" onClick={() => setAll(true)}>
                    {t('board.more', { n: over.length - DONE })}
                  </Button>
                </li>
              )}
            </Group>
          </div>
        </>
      )}
    </nav>
  );
}

function Group({ name, n, tone, children }: { name: string; n: number; tone?: 'wait'; children: ReactNode }) {
  if (!n) return null;
  return (
    <section className="board-group" data-tone={tone} aria-label={name}>
      <h2>
        {name} <span className="board-count">{n}</span>
      </h2>
      <ul>{children}</ul>
    </section>
  );
}

const From = ({ name }: { name: string | null }) =>
  name && <span className="board-from">{t('board.from', { name })}</span>;

function TaskRow({
  task,
  members,
  seen,
  from,
  open,
  onOpen,
}: {
  task: BoardTask;
  members: CrewMember[];
  seen: Seen;
  from: string | null;
  open: boolean;
  onOpen: () => void;
}) {
  const { now, card } = task;
  const why = now?.why ?? null;
  const p = pill(task, !!card, now);
  const over = !waits(task) && !works(task);
  // A finished task's group says it is done; only one that ended otherwise needs a word
  const plain = over && task.status === 'done';
  const note = card ? say(card.say) : waits(task) ? reason(why) : null;
  return (
    <li className="board-item" data-open={open || undefined}>
      <Button
        variant="row"
        size="md"
        className="board-row"
        data-over={over || undefined}
        aria-current={open || undefined}
        aria-label={t('board.open', { title: task.title, state: p.text })}
        onClick={onOpen}
      >
        <span className="board-head">
          <span className="board-name" title={task.title}>
            {task.title}
          </span>
          {plain ? (
            <time className="board-time" dateTime={task.updatedAt}>
              {when(task.updatedAt)}
            </time>
          ) : (
            <span className="task-pill" data-tone={p.tone}>
              {p.text}
            </span>
          )}
        </span>
        {note && <span className="board-note">{note}</span>}
        {now && works(task) && (
          <span className="board-work">
            {now.steps.length > 1 && <Steps label={t('task.steps')} steps={now.steps} />}
            <span className="task-workers">
              <Workers progress={now} members={members} seen={seen} brief />
            </span>
          </span>
        )}
        <From name={from} />
      </Button>
    </li>
  );
}
