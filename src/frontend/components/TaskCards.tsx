import { type CSSProperties, memo, useEffect, useState } from 'react';
import type { Question, Task } from '../../backend/domain/records';
import type { CrewMember } from '../../backend/domain/crew';
import type { Act } from '../../backend/domain/activity';
import type { TaskProgress, TaskResult } from '../../backend/app/tasks';
import { ACTIVE, type Say } from '../../shared';
import { call, onActivity } from '../api';
import { COLORS } from '../crew';
import { acting, say } from '../locale';
import { duration, until } from '../time';
import { Button } from '../ui/Button';
import { Steps } from '../ui/Steps';
import { Chevron, CloseIcon } from './Icons';
import { Undo } from './Undo';
import { t } from '../lang';

// Stopped at the usage limit: nothing went wrong, the task waits until the limit lifts
const limited = (why: Say | null | undefined) => why?.code === 'task.limit';

// The pill says where the task is, in the words of its current stage while it works
function pill(task: Task, asking: boolean, why: Say | null): { text: string; tone: 'work' | 'wait' | 'stop' } {
  if (asking) return { text: t('task.needsAnswer'), tone: 'wait' };
  if (task.status === 'stopping') return { text: t('task.stopping'), tone: 'wait' };
  if (task.status === 'stopped' && limited(why)) {
    if (typeof why?.until !== 'number') return { text: t('task.limit'), tone: 'wait' };
    return { text: t('task.limitUntil', { at: until(why.until) }), tone: 'wait' };
  }
  if (task.status === 'stopped' && why?.code === 'task.blocked') return { text: t('task.stopped'), tone: 'wait' };
  if (task.status === 'stopped') return { text: t('task.stopped'), tone: 'stop' };
  if (task.status === 'failed') return { text: t('mark.failed'), tone: 'stop' };
  if (task.status === 'queued') return { text: t('mark.waiting'), tone: 'work' };
  if (task.status === 'fixing') return { text: t('task.fixing'), tone: 'work' };
  return { text: task.stage ? t('camp.doing', { step: task.stage.split(', ')[0] }) : t('task.working'), tone: 'work' };
}

// Why a task ended, without its title, which the card already says; a stop the user asked for needs no reason
function reason(why: Say | null) {
  if (!why || ['task.stopped', 'task.stopRequest'].includes(why.code)) return null;
  // The pill already says until when
  if (limited(why)) return t('task.limitWhy');
  return say(['task.fail', 'task.blocked'].includes(why.code) ? (why.why as Say) : why);
}

// How long a step has run, ticking once a second and not while nobody can see it
function Elapsed({ since }: { since: string }) {
  const [, tick] = useState(0);
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined;
    const run = () => {
      clearInterval(timer);
      if (document.hidden) return;
      tick((n) => n + 1);
      timer = setInterval(() => tick((n) => n + 1), 1000);
    };
    run();
    document.addEventListener('visibilitychange', run);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', run);
    };
  }, []);
  return duration(Math.max(0, Date.now() - Date.parse(since)) / 1000);
}

// Research tasks look things up; the rest change the project, which shows on a screen
function KindIcon({ kind }: { kind: string }) {
  return kind === 'research' ? (
    <svg viewBox="0 0 24 24" className="task-icon" aria-hidden="true">
      <circle cx="10.5" cy="10.5" r="6.5" fill="none" stroke="currentColor" strokeWidth="2" />
      <path d="M15.5 15.5L21 21" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  ) : (
    <svg viewBox="0 0 24 24" className="task-icon" aria-hidden="true">
      <rect x="3" y="4" width="18" height="12.5" rx="1.5" fill="none" stroke="currentColor" strokeWidth="2" />
      <path d="M9 20.5h6M12 16.5v4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

// Small framed buttons in the card's warm tones rather than links, so a stop and a log do not read alike
function TaskLink(props: Parameters<typeof Button>[0]) {
  return <Button variant="secondary" size="sm" className="task-link" {...props} />;
}

// Who is at work on a task's steps, for how long, and what each is doing this moment
function Workers({
  progress,
  members,
  seen,
}: {
  progress: TaskProgress;
  members: CrewMember[];
  seen: Record<string, { act: Act; at: number }>;
}) {
  const working = progress.steps.filter((s) => s.state === 'work' && s.since);
  return working.map((s) => {
    const member = members.find((m) => m.id === s.memberId);
    const fresh = seen[`${progress.taskId}:${s.memberId}`];
    // What the feed said during an earlier step no longer holds
    const act =
      fresh && fresh.at >= Date.parse(s.since!) ? fresh.act : progress.acts.find((a) => a.memberId === s.memberId)?.act;
    const color = member && COLORS[member.base];
    return (
      <p key={s.id} className="task-worker">
        <span className="hired-dot" style={color ? ({ '--tag': color } as CSSProperties) : undefined} />
        {member && <b>{member.nickname}</b>}
        {/* The pill already names the step when there is only one */}
        {working.length > 1 && <span className="task-step">{s.label}</span>}
        <span className="task-clock">
          <Elapsed since={s.since!} />
          {s.tries > 1 && ` · ${t('task.try', { n: s.tries })}`}
        </span>
        {act && (
          <span className="task-act" title={acting(act, true)}>
            {acting(act)}
          </span>
        )}
      </p>
    );
  });
}

// One opened low in the strip is brought into it whole, and takes the keyboard from the button that opened it
const reveal = (card: HTMLElement | null) => {
  card?.scrollIntoView({ block: 'nearest' });
  card?.querySelector('button')?.focus({ preventScroll: true });
};

// One pinned card per task still open: the first tells its whole story and the others take a line each; a finished
// task's card goes and its report stays in the chat
export const TaskCards = memo(function TaskCards({
  tasks,
  progress,
  results,
  cards,
  members,
  onLog,
  onAnswer,
  onConnect,
}: {
  tasks: Task[];
  progress: TaskProgress[];
  results: TaskResult[];
  // The answer cards still open
  cards: Question[];
  members: CrewMember[];
  lang: string;
  onLog: (taskId: number) => void;
  onAnswer: (questionId: number) => void;
  onConnect: () => void;
}) {
  const question = (task: Task) => cards.find((q) => q.taskId === task.id);
  // Past a few the strip scrolls, so what waits on the user comes first, then what is at work
  const rank = (task: Task) => (question(task) ? 0 : ACTIVE.includes(task.status) ? 1 : 2);
  const open = tasks.filter((task) => task.status !== 'done' && !task.dismissed).sort((a, b) => rank(a) - rank(b));
  // The card the user opened, when it is not the first
  const [opened, setOpened] = useState<number | null>(null);
  // Stop asks once inline, since a click cuts off the work in progress
  const [stopping, setStopping] = useState<number | null>(null);
  // The keyboard goes back to the stop button it came from
  const [kept, setKept] = useState<number | null>(null);
  const [seen, setSeen] = useState<Record<string, { act: Act; at: number }>>({});
  useEffect(
    () =>
      onActivity(({ taskId, memberId, act }) => {
        if (taskId !== null) setSeen((all) => ({ ...all, [`${taskId}:${memberId}`]: { act, at: Date.now() } }));
      }),
    [],
  );
  if (!open.length) return null;
  const full = open.find((task) => task.id === opened) ?? open[0];
  return (
    <section className="task-cards" aria-label={t('task.open')}>
      {/* Past two the strip may scroll, and nothing else says there are more */}
      {open.length > 2 && <p className="task-count">{t('task.count', { n: open.length })}</p>}
      {open.map((task) => {
        const asking = question(task);
        const now = progress.find((p) => p.taskId === task.id);
        const why = now?.why ?? null;
        const p = pill(task, !!asking, why);
        const ended = ['stopped', 'failed'].includes(task.status);
        const stoppable = ACTIVE.includes(task.status);
        const because = ended ? reason(why) : null;
        const result = results.find((r) => r.taskId === task.id);
        const head = (
          <span className="task-head">
            <KindIcon kind={task.kind} />
            <span className="task-title" title={task.title}>
              {task.title}
            </span>
            <span className="task-pill" data-tone={p.tone} title={because ?? undefined}>
              {p.text}
            </span>
          </span>
        );
        const answer = asking && (
          <TaskLink variant="primary" onClick={() => onAnswer(asking.id)}>
            {t('task.answer')}
          </TaskLink>
        );
        if (task !== full)
          return (
            <div
              className="task-card"
              key={task.id}
              role="group"
              data-status={task.status}
              aria-label={t('task.card', { title: task.title })}
            >
              {head}
              <span className="task-actions">
                {answer}
                <Button
                  variant="quiet"
                  size="sm"
                  iconOnly
                  aria-label={t('task.more', { title: task.title })}
                  title={t('task.more', { title: task.title })}
                  onClick={() => setOpened(task.id)}
                >
                  <Chevron />
                </Button>
              </span>
            </div>
          );
        return (
          <div
            className="task-card"
            key={task.id}
            ref={task.id === opened ? reveal : undefined}
            role="group"
            data-status={task.status}
            data-full
            aria-label={t('task.card', { title: task.title })}
          >
            {head}
            {/* A task still being handed out has only that one step */}
            {now && (now.steps.length > 1 || stoppable || because) && (
              <div className="task-story">
                {now.steps.length > 1 && (
                  <span className="task-track">
                    <Steps label={t('task.steps')} steps={now.steps} />
                  </span>
                )}
                <div className="task-workers">
                  {because ? (
                    <p className="task-why" title={because}>
                      {because}
                    </p>
                  ) : (
                    <Workers progress={now} members={members} seen={seen} />
                  )}
                </div>
              </div>
            )}
            <span className="task-actions">
              {answer}
              {stoppable && stopping !== task.id && (
                <TaskLink
                  autoFocus={kept === task.id}
                  onBlur={() => setKept(null)}
                  onClick={() => setStopping(task.id)}
                >
                  {t('task.stop')}
                </TaskLink>
              )}
              {stoppable && stopping === task.id && (
                <span className="task-confirm" role="group" aria-label={t('task.stopConfirm')}>
                  {t('task.stopAsk')}
                  <TaskLink
                    variant="primary"
                    tone="danger"
                    onClick={() => {
                      setStopping(null);
                      call('tasks.stop', { id: task.id });
                    }}
                  >
                    {t('task.stop')}
                  </TaskLink>
                  <TaskLink
                    variant="quiet"
                    autoFocus
                    onClick={() => {
                      setStopping(null);
                      setKept(task.id);
                    }}
                  >
                    {t('action.cancel')}
                  </TaskLink>
                </span>
              )}
              {ended && why?.code === 'task.blocked' && <TaskLink onClick={onConnect}>{t('chat.connect')}</TaskLink>}
              {ended && <TaskLink onClick={() => call('tasks.resume', { id: task.id })}>{t('task.resume')}</TaskLink>}
              <TaskLink onClick={() => onLog(task.id)}>{t('tab.log')}</TaskLink>
              {ended && (
                <Undo
                  title={task.title}
                  result={result}
                  trigger={(open, label) => (
                    <TaskLink tone={result?.undone ? undefined : 'danger'} onClick={open}>
                      {label}
                    </TaskLink>
                  )}
                />
              )}
              {ended && (
                <Button
                  variant="quiet"
                  size="sm"
                  iconOnly
                  bare
                  className="task-dismiss"
                  aria-label={t('task.dismiss')}
                  title={t('task.dismiss')}
                  onClick={() => call('tasks.dismiss', { id: task.id })}
                >
                  <CloseIcon />
                </Button>
              )}
            </span>
          </div>
        );
      })}
    </section>
  );
});
