import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Event, Handback, Session, Task } from '../../backend/domain/records';
import type { CrewMember } from '../../backend/domain/crew';
import { baseKey } from '../../shared';
import { call, follow } from '../api';
import { clock, day, sameDay } from '../time';
import { Button } from '../ui/Button';
import { Choice } from '../ui/Choice';
import { Empty } from '../ui/Empty';
import { Toolbar, ToolbarEnd } from '../ui/Toolbar';
import { Chevron, MarkIcon, MemberDot } from './Icons';
import { Inline, Markdown } from './Markdown';
import type { ChangesTarget } from './Changes';
import { roleName, say } from '../locale';
import { type Key, lang, t } from '../lang';
import { useStickToBottom } from '../stick';
import { Usage, type Spent, UsageTotal } from './Usage';

const ALL = 'all';
// Only what waits, was sent back, or failed
const TROUBLE = 'trouble';
// A long log opens on its newest rows, and more are drawn as the user scrolls up to them
const FIRST = 150;
const MORE = 300;
export type Logged = Handback & { version?: number };
// A line of the record with its detail read once, as it comes in
type Entry = { event: Event; handback: Logged | null; errors: string[] | null; mark: Mark };

export function Log({
  session,
  members,
  taskId,
  onTask,
  only,
  onOnly,
  onChanges,
}: {
  session: Session;
  members: CrewMember[];
  taskId: number | null;
  onTask: (id: number | null) => void;
  // Rows of one member, by key, or those in trouble; null shows every row
  only: string | null;
  onOnly: (only: string | null) => void;
  onChanges: (target: ChangesTarget) => void;
}) {
  // Null until read, so an empty log is told from one not read yet
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [usage, setUsage] = useState<Spent[]>([]);
  const [showUsage, setShowUsage] = useState(false);
  useEffect(() => {
    let last = 0;
    // The record only grows, so each change reads the lines after the last one it has
    const stops = [
      follow(
        () => call('events.list', { sessionId: session.id, after: last }),
        (events) => {
          last = events.at(-1)?.id ?? last;
          setEntries((old) => (old && !events.length ? old : [...(old ?? []), ...events.map(read)]));
        },
        (topic) => ['log', 'tasks', 'messages', 'members', 'runs'].includes(topic),
        session.id,
      ),
      follow(
        () => call('tasks.list', { sessionId: session.id }),
        setTasks,
        (topic) => topic === 'tasks',
        session.id,
      ),
      follow(
        () => call('usage.list', { sessionId: session.id }),
        setUsage,
        (topic) => ['runs', 'members'].includes(topic),
        session.id,
      ),
    ];
    return () => stops.forEach((stop) => stop());
  }, [session.id]);

  const past = passed(entries ?? []);
  const shown = (entries ?? []).filter(
    (e) =>
      !past.has(e.event.id) &&
      (taskId === null || e.event.taskId === taskId) &&
      (only === null ||
        (only === TROUBLE ? ['bad', 'wait'].includes(e.mark.state) : baseOf(e.event, members) === only)),
  );
  // Whoever has a row, in the crew's order; a copy counts as the member it copies
  const seen = new Set((entries ?? []).map((e) => baseOf(e.event, members)));
  const authors = [...new Set(members.map((m) => m.base))].filter((base) => seen.has(base));
  return (
    <div className="log">
      <Toolbar title={t('tab.log')}>
        <Choice
          label={t('log.task')}
          value={taskId ? String(taskId) : ALL}
          options={[
            { value: ALL, label: t('log.allTasks') },
            ...tasks.map((t) => ({ value: String(t.id), label: `#${t.id} ${t.title}` })),
          ]}
          onChange={(v) => onTask(v === ALL ? null : Number(v))}
        />
        <Choice
          label={t('log.only')}
          value={only ?? ALL}
          options={[
            { value: ALL, label: t('log.allRows') },
            { value: TROUBLE, label: t('log.trouble') },
            ...authors.map((base) => ({
              value: base,
              label: members.find((m) => m.key === base)?.role ?? roleName(base),
            })),
          ]}
          onChange={(v) => onOnly(v === ALL ? null : v)}
        />
        {usage.length > 0 && (
          <ToolbarEnd>
            <Button
              variant="link"
              tone="muted"
              size="sm"
              className="usage-toggle"
              aria-expanded={showUsage}
              title={t('log.usage')}
              onClick={() => setShowUsage(!showUsage)}
            >
              <UsageTotal usage={usage} />
              <Chevron />
            </Button>
          </ToolbarEnd>
        )}
      </Toolbar>
      {showUsage && usage.length > 0 && <Usage usage={usage} members={members} />}
      {entries && !shown.length && (
        <Empty>{t(entries.length && (taskId || only) ? 'log.noneSuch' : 'log.empty')}</Empty>
      )}
      {entries && (
        <div className="log-sheet">
          <LogList
            // Another view of the log starts at its bottom, on its newest rows
            key={`${taskId} ${only}`}
            entries={shown}
            tasks={tasks}
            members={members}
            onChanges={onChanges}
          />
        </div>
      )}
    </div>
  );
}

function LogList({
  entries,
  tasks,
  members,
  onChanges,
}: {
  entries: Entry[];
  tasks: Task[];
  members: CrewMember[];
  onChanges: (target: ChangesTarget) => void;
}) {
  const [open, setOpen] = useState<number | null>(null);
  // How many of the oldest rows are not drawn; counted from the top, so rows that come in never push one out
  const [skip, setSkip] = useState(() => Math.max(0, entries.length - FIRST));
  const list = useStickToBottom<HTMLOListElement>([]);
  const scroll = list.ref;
  const expanded = useRef<HTMLElement>(null);
  // How far the bottom was when older rows were asked for
  const below = useRef<number | null>(null);

  useLayoutEffect(() => {
    const el = scroll.current!;
    if (below.current !== null) el.scrollTop = el.scrollHeight - below.current;
    below.current = null;
  }, [skip]);

  useLayoutEffect(() => {
    if (open === null) return;
    const el = scroll.current;
    const row = expanded.current;
    if (!el || !row) return;
    const viewport = el.getBoundingClientRect();
    const bounds = row.getBoundingClientRect();
    const top = viewport.top + el.clientTop;
    if (bounds.top < top) {
      el.scrollTop += bounds.top - top;
    } else if (bounds.bottom > top + el.clientHeight) {
      el.scrollTop += Math.min(bounds.bottom - top - el.clientHeight, bounds.top - top);
    }
  }, [open]);

  // The same function each time, so a change redraws only the rows it touched
  const { unstick } = list;
  const toggle = useCallback(
    (id: number, opening: boolean, row: HTMLElement) => {
      expanded.current = row;
      if (opening) unstick();
      setOpen(opening ? id : null);
    },
    [unstick],
  );

  const who = new Map(members.map((m) => [m.id, m]));
  const drawn = entries.slice(skip);
  return (
    <ol
      ref={scroll}
      className="log-list"
      aria-label={t('log.list')}
      onScroll={(e) => {
        list.onScroll();
        const el = e.currentTarget;
        if (!skip || below.current !== null || el.scrollTop > el.clientHeight) return;
        below.current = el.scrollHeight - el.scrollTop;
        setSkip(Math.max(0, skip - MORE));
      }}
    >
      {drawn.map((entry, i) => {
        const { event: e } = entry;
        const task = e.taskId === null ? undefined : tasks.find((t) => t.id === e.taskId);
        return (
          <Row
            key={e.id}
            entry={entry}
            day={!i || !sameDay(drawn[i - 1].event.at, e.at) ? day(e.at) : null}
            role={(e.memberId && who.get(e.memberId)?.role) || (e.memberId && e.say.role ? roleName(e.say.role) : null)}
            base={baseOf(e, members)}
            title={task?.title}
            open={open === e.id}
            lang={lang()}
            onToggle={toggle}
            onChanges={onChanges}
          />
        );
      })}
    </ol>
  );
}

const Row = memo(function Row({
  entry: { event: e, handback: hb, errors, mark },
  day,
  role,
  base,
  title,
  open,
  onToggle,
  onChanges,
}: {
  entry: Entry;
  // The day that starts with this row
  day: string | null;
  role: string | null;
  base: string | null;
  title?: string;
  open: boolean;
  // Its words follow the window's language, which nothing else here tells apart
  lang: string;
  onToggle: (id: number, opening: boolean, row: HTMLElement) => void;
  onChanges: (target: ChangesTarget) => void;
}) {
  // A handback with nothing past its summary, as an assignment's, has nothing to open
  const opens = !!((hb && hasDetail(hb)) || errors);
  const words = wordsOf(say(e.say), role);
  const label = t(mark.label);
  return (
    <>
      {day && <li className="day">{day}</li>}
      <li className="log-row" data-kind={e.kind} data-state={mark.state}>
        <Button
          variant="row"
          className="log-line"
          disabled={!opens}
          aria-expanded={opens ? open : undefined}
          // The parts sit apart by margins alone, so read aloud they would run together
          aria-label={`${clock(e.at, true)} ${label} ${role ?? t('log.app')} ${words}`}
          onClick={({ currentTarget }) => onToggle(e.id, !open, currentTarget.parentElement!)}
        >
          <time>{clock(e.at, true)}</time>
          <span className="log-mark" data-state={mark.state} role="img" aria-label={label} title={label}>
            <MarkIcon state={mark.state} />
          </span>
          {base && <MemberDot base={base} />}
          <span className="log-who">{role ?? t('log.app')}</span>
          <span className="log-text">{words}</span>
        </Button>
        {hb && open && (
          <HandbackView
            hb={hb}
            onFile={
              hb.version && e.taskId
                ? (file) =>
                    onChanges({
                      taskId: e.taskId!,
                      title: title ?? `#${e.taskId}`,
                      versionId: hb.version!,
                      file,
                      files: hb.files,
                    })
                : null
            }
          />
        )}
        {errors && open && (
          <div className="log-detail">
            <ul>
              {group(errors).map(([text, n]) => (
                <li key={text}>
                  <code>{text}</code>
                  {n > 1 && <span className="muted"> ×{n}</span>}
                </li>
              ))}
            </ul>
          </div>
        )}
      </li>
    </>
  );
});

export function HandbackView({ hb, onFile }: { hb: Logged; onFile: ((file: string) => void) | null }) {
  return (
    <div className="log-detail">
      {hb.files.length > 0 && (
        <section>
          <h4>{t('diff.files')}</h4>
          <ul className="files">
            {hb.files.map((f) => (
              <li key={f}>
                {onFile ? (
                  <Button variant="link" title={t('diff.show')} onClick={() => onFile(f)}>
                    <code>{f}</code>
                  </Button>
                ) : (
                  <code>{f}</code>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {hb.points.length > 0 && (
        <section>
          <h4>{t('log.notes')}</h4>
          <ul>
            {hb.points.map((p) => (
              <li key={p}>
                <Inline text={p} />
              </li>
            ))}
          </ul>
        </section>
      )}
      {hb.notes?.length > 0 && (
        <section>
          <h4>{t('log.remarks')}</h4>
          <ul>
            {hb.notes.map((n) => (
              <li key={n}>
                <Inline text={n} />
              </li>
            ))}
          </ul>
        </section>
      )}
      {hb.checks.length > 0 && (
        <section>
          <h4>{t('log.checks')}</h4>
          <pre>{hb.checks.join('\n')}</pre>
        </section>
      )}
      {hb.body && <Markdown className="log-body" text={hb.body} />}
    </div>
  );
}

function read(event: Event): Entry {
  const detail = event.kind === 'step' && event.detail ? JSON.parse(event.detail) : null;
  const handback = readHandback(detail);
  const errors = handback ? null : readErrors(detail);
  return { event, handback, errors, mark: markOf(event, handback, errors) };
}

// A stage's start is past once its task has a later status line: the next stage's, or the task's end
function passed(entries: Entry[]) {
  const past = new Set<number>();
  const later = new Set<number | null>();
  for (let i = entries.length - 1; i >= 0; i--) {
    const { event: e } = entries[i];
    if (e.kind !== 'status') continue;
    if (e.say.code === 'task.stage' && later.has(e.taskId)) past.add(e.id);
    later.add(e.taskId);
  }
  return past;
}

// Whose line it is, by key; a copy's is its original's, and one long gone is known by the role the line itself names
function baseOf(e: Event, members: CrewMember[]) {
  if (!e.memberId) return null;
  return members.find((m) => m.id === e.memberId)?.base ?? (e.say.role ? baseKey(String(e.say.role)) : null);
}

type Mark = { state: 'ok' | 'bad' | 'wait' | 'work' | 'info'; label: Key };

function markOf(e: Event, hb: Handback | null, errors: string[] | null): Mark {
  const mark = (state: Mark['state'], label: Key) => ({ state, label });
  if (e.kind === 'status') {
    if (e.detail === 'done') return mark('ok', 'mark.done');
    if (e.detail === 'failed') return mark('bad', 'mark.failed');
    if (e.detail === 'stopping' || e.detail === 'stopped') return mark('wait', 'mark.stopped');
    if (e.detail === 'waiting') return mark('wait', 'mark.waiting');
    // The line stays once the task moves on, so it says that it started rather than that it is at work
    if (e.say.code === 'task.start') return mark('info', 'mark.started');
    return mark('work', 'mark.working');
  }
  if (errors) return mark('bad', 'mark.failed');
  if (hb) return hb.verdict === 'rework' ? mark('wait', 'mark.rework') : mark('ok', 'mark.done');
  if (e.kind === 'step') return e.detail ? mark('wait', 'mark.incomplete') : mark('info', 'mark.started');
  if (['task.unsaid', 'task.notPassed'].includes(e.say.code)) return mark('bad', 'mark.failed');
  if (e.kind === 'denied') return mark('bad', 'mark.denied');
  if (e.kind === 'approved') return mark('ok', 'mark.approved');
  if (e.kind === 'refused') return mark('wait', 'mark.refused');
  if (e.kind === 'waiting' || e.kind === 'stale') return mark('wait', 'mark.waiting');
  return mark('info', 'mark.note');
}

// A line already led by its role drops the role from its words, and a step named for its role, as 코드 작성 is, says it once
function wordsOf(text: string, role: string | null) {
  if (!role) return text;
  const words = text.replace(`${role}: `, '');
  return words.startsWith(`${role} `) ? words.slice(role.length + 1) : words;
}

export function hasDetail(hb: Logged) {
  return !!(hb.files.length || hb.points.length || hb.checks.length || hb.notes?.length || hb.body);
}

function group(errors: string[]): [string, number][] {
  const counts = new Map<string, number>();
  for (const e of errors) counts.set(e, (counts.get(e) ?? 0) + 1);
  return [...counts];
}

function readHandback(d: Record<string, unknown> | null): Logged | null {
  return d && Array.isArray(d.files) && Array.isArray(d.checks) ? (d as Logged) : null;
}

function readErrors(d: Record<string, unknown> | null): string[] | null {
  return d && Array.isArray(d.errors) ? d.errors : null;
}
