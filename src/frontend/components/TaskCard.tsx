import { useEffect, useState } from 'react';
import type { Task } from '../../backend/domain/records';
import type { BoardTask } from '../../backend/app/talk';
import type { CrewMember } from '../../backend/domain/crew';
import type { Act } from '../../backend/domain/activity';
import type { TaskProgress, TaskResult } from '../../backend/app/tasks';
import { ACTIVE, LED, type Say } from '../../shared';
import { call, onActivity } from '../api';
import { acting, say } from '../locale';
import { duration, until } from '../time';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { Steps } from '../ui/Steps';
import type { ChangesTarget } from './Changes';
import { MemberDot } from './Icons';
import { NameWorkflow } from './NameWorkflow';
import { Undo } from './Undo';
import { t } from '../lang';

// Stopped at the usage limit: nothing went wrong, the task waits until the limit lifts
const limited = (why: Say | null | undefined) => why?.code === 'task.limit';

// The pill says where the task is, in the words of its current stage while it works
export function pill(
  task: Pick<Task, 'status' | 'stage'>,
  asking: boolean,
  now: TaskProgress | null | undefined,
): { text: string; tone: 'work' | 'wait' | 'stop' | 'done' } {
  const why = now?.why ?? null;
  if (asking) return { text: t('task.needsAnswer'), tone: 'wait' };
  if (task.status === 'done') return { text: t('mark.done'), tone: 'done' };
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
  // Of steps side by side, the stage names those already over too
  const step = now?.steps.find((s) => s.state === 'work')?.label ?? task.stage?.split(', ')[0];
  return { text: step ? t('camp.doing', { step }) : t('task.working'), tone: 'work' };
}

// Why a task ended, without its title, which the card already says; a stop the user asked for needs no reason
export function reason(why: Say | null) {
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
export function KindIcon({ kind }: { kind: string }) {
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

const ENDED = ['done', 'stopped', 'failed'];
// Small framed buttons in the card's warm tones rather than links, so a stop and a log do not read alike
function TaskLink(props: Parameters<typeof Button>[0]) {
  return <Button variant="secondary" size="sm" className="task-link" {...props} />;
}

export type Seen = Record<string, { act: Act; at: number }>;
// What each member was last seen doing on each task, since the window opened
export function useSeen() {
  const [seen, setSeen] = useState<Seen>({});
  useEffect(
    () =>
      onActivity(({ taskId, memberId, act }) => {
        if (taskId !== null) setSeen((all) => ({ ...all, [`${taskId}:${memberId}`]: { act, at: Date.now() } }));
      }),
    [],
  );
  return seen;
}

// Who is at work on a task's steps, for how long, and what each is doing this moment
export function Workers({
  progress,
  members,
  seen,
  brief,
}: {
  progress: TaskProgress;
  members: CrewMember[];
  seen: Seen;
  // Who and since when alone, where there is room for no more
  brief?: boolean;
}) {
  const working = progress.steps.filter((s) => s.state === 'work' && s.since);
  return working.map((s) => {
    const member = members.find((m) => m.id === s.memberId);
    const fresh = seen[`${progress.taskId}:${s.memberId}`];
    // What the feed said during an earlier step no longer holds
    const act =
      fresh && fresh.at >= Date.parse(s.since!) ? fresh.act : progress.acts.find((a) => a.memberId === s.memberId)?.act;
    return (
      <p key={s.id} className="task-worker">
        {member && <MemberDot base={member.base} />}
        {member && <b>{member.nickname}</b>}
        {/* The pill already names the step when there is only one */}
        {working.length > 1 && <span className="task-step">{s.label}</span>}
        <span className="task-clock">
          <Elapsed since={s.since!} />
          {s.tries > 1 && ` · ${t('task.try', { n: s.tries })}`}
        </span>
        {act && !brief && (
          <span className="task-act" title={acting(act, true)}>
            {acting(act)}
          </span>
        )}
      </p>
    );
  });
}

// How a task stands, at the top of its own window: its steps, who is at it, and what the user can do about it
export function TaskCard({
  projectId,
  task,
  result,
  members,
  seen,
  onLog,
  onChanges,
  onConnect,
  onWorkflow,
}: {
  projectId: number;
  task: BoardTask;
  result: TaskResult | undefined;
  members: CrewMember[];
  seen: Seen;
  onLog: (taskId: number) => void;
  onChanges: (target: ChangesTarget) => void;
  onConnect: () => void;
  onWorkflow: (kind: string) => void;
}) {
  const [naming, setNaming] = useState(false);
  // The workflow its steps were just saved as
  const [saved, setSaved] = useState<string | null>(null);
  async function keep(label: string, use: string) {
    const r = await call('workflows.create', { projectId, label, use, from: { taskId: task.id } });
    if (!r.ok) return r.problems as Say[];
    setSaved(r.kind);
    return null;
  }
  // Stop asks once inline, since a click cuts off the work in progress
  const [stopping, setStopping] = useState(false);
  // The keyboard goes back to the stop button it came from
  const [kept, setKept] = useState(false);
  const { now } = task;
  const why = now?.why ?? null;
  const p = pill(task, !!task.card, now);
  const ended = ['stopped', 'failed'].includes(task.status);
  const stoppable = ACTIVE.includes(task.status);
  const because = ended ? reason(why) : null;
  return (
    <div
      className="task-card"
      role="group"
      data-status={task.status}
      aria-label={t('task.card', { title: task.title })}
    >
      <span className="task-head">
        <KindIcon kind={task.kind} />
        <h2 className="task-title" title={task.title}>
          {task.title}
        </h2>
        <span className="task-pill" data-tone={p.tone} title={because ?? undefined}>
          {p.text}
        </span>
      </span>
      {now && (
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
        {stoppable && !stopping && (
          <TaskLink autoFocus={kept} onBlur={() => setKept(false)} onClick={() => setStopping(true)}>
            {t('task.stop')}
          </TaskLink>
        )}
        {stoppable && stopping && (
          <span className="task-confirm" role="group" aria-label={t('task.stopConfirm')}>
            {t('task.stopAsk')}
            <TaskLink
              variant="primary"
              tone="danger"
              onClick={() => {
                setStopping(false);
                void call('tasks.stop', { id: task.id });
              }}
            >
              {t('task.stop')}
            </TaskLink>
            <TaskLink
              variant="quiet"
              autoFocus
              onClick={() => {
                setStopping(false);
                setKept(true);
              }}
            >
              {t('action.cancel')}
            </TaskLink>
          </span>
        )}
        {ended && why?.code === 'task.blocked' && <TaskLink onClick={onConnect}>{t('chat.connect')}</TaskLink>}
        {ended && (
          <TaskLink variant="primary" onClick={() => void call('tasks.resume', { id: task.id })}>
            {t('task.resume')}
          </TaskLink>
        )}
        {/* Puts it with the finished ones, so it no longer waits on the user */}
        {ended && !task.dismissed && (
          <TaskLink onClick={() => void call('tasks.dismiss', { id: task.id })}>{t('task.dismiss')}</TaskLink>
        )}
        {/* Steps the lead chose for this request can be kept for the next one like it */}
        {task.kind === LED && (
          <TaskLink onClick={() => (saved ? onWorkflow(saved) : setNaming(true))}>
            {t(saved ? 'wf.open' : 'wf.keep')}
          </TaskLink>
        )}
        <TaskLink onClick={() => onLog(task.id)}>{t('tab.log')}</TaskLink>
      </span>
      {naming && (
        <NameWorkflow title={t('wf.keep')} label={task.title} onSave={keep} onClose={() => setNaming(false)} />
      )}
      {result && ENDED.includes(task.status) && <TaskFiles result={result} title={task.title} onChanges={onChanges} />}
    </div>
  );
}

// The files an ended task changed, each opening its diff, and the undo or, once undone, the way back
function TaskFiles({
  result,
  title,
  onChanges,
}: {
  result: TaskResult;
  title: string;
  onChanges: (target: ChangesTarget) => void;
}) {
  const { taskId, versionId, files, kept, undone } = result;
  if (!files.length) return null;
  return (
    <div className="task-files">
      <span className="muted">{t('diff.files')}</span>
      {undone && <Badge tone="wait">{t('undo.done')}</Badge>}
      {files.map((file) =>
        kept ? (
          <Button
            key={file}
            variant="link"
            title={t('diff.show')}
            onClick={() => onChanges({ taskId, title, versionId, file, files })}
          >
            {file}
          </Button>
        ) : (
          <span key={file}>{file}</span>
        ),
      )}
      <Undo
        title={title}
        result={result}
        trigger={(open, label) => (
          <Button variant="link" tone={undone ? undefined : 'danger'} onClick={open}>
            {label}
          </Button>
        )}
      />
      {!kept && <p className="task-files-note">{t('diff.noGit')}</p>}
    </div>
  );
}
