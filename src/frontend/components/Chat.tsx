import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Message, Session, Task } from '../../backend/domain/records';
import type { CrewMember } from '../../backend/domain/crew';
import type { TaskProgress, TaskResult } from '../../backend/app/tasks';
import type { Image, Mode } from '../../shared';
import { call, follow, onStream } from '../api';
import { giveBack } from '../drafts';
import { lang } from '../lang';
import type { First } from '../workspace';
import type { ChangesTarget } from './Changes';
import { type Command, Composer } from './Composer';
import { showCard } from './AnswerCard';
import { ChatStart, Messages, type Queued } from './Messages';
import { TaskCards } from './TaskCards';

// A list read again keeps the rows that did not change, and itself when none did, so only what changed is drawn again
function keep<T>(have: T[], next: T[], same: (a: T, b: T) => boolean) {
  const rows = next.map((v, i) => (have[i] && same(have[i], v) ? have[i] : v));
  return rows.length === have.length && rows.every((v, i) => v === have[i]) ? have : rows;
}
const sameMessage = (a: Message, b: Message) =>
  a.id === b.id && a.createdAt === b.createdAt && a.question?.answer === b.question?.answer;
const sameTask = (a: Task, b: Task) =>
  a.id === b.id &&
  a.updatedAt === b.updatedAt &&
  a.kind === b.kind &&
  a.status === b.status &&
  a.dismissed === b.dismissed;
const sameResult = (a: TaskResult, b: TaskResult) =>
  a.versionId === b.versionId && a.kept === b.kept && a.undone === b.undone;
const sameProgress = (a: TaskProgress, b: TaskProgress) => JSON.stringify(a) === JSON.stringify(b);

// The newest of a function under one name, so handing it down does not redraw what takes it
function useLatest<A extends unknown[], R>(fn: (...args: A) => R) {
  const latest = useRef(fn);
  latest.current = fn;
  return useCallback((...args: A) => latest.current(...args), []);
}

// The conversation of one session: it reads and follows the record, and hands what is said to the parts that draw it
export function Chat({
  first,
  members,
  session,
  mode,
  onMode,
  onWaiting,
  onLog,
  onChanges,
  onConnect,
  show,
  commands,
}: {
  // What the window read before it drew, so the session it opens on starts with its messages in place
  first: First | null;
  members: CrewMember[];
  session: Session;
  mode: Mode;
  onMode: (m: Mode) => void;
  onWaiting: (waiting: boolean) => void;
  onLog: (taskId: number) => void;
  onChanges: (target: ChangesTarget) => void;
  // Opens the Connect tab, where a login or a key is put right
  onConnect: () => void;
  // The card a notification was about, brought into view once its session has been read
  show: { questionId: number } | null;
  commands: Command[];
}) {
  const opening = first?.session.id === session.id ? first : null;
  const [messages, setMessages] = useState<Message[]>(opening?.messages ?? []);
  const [tasks, setTasks] = useState<Task[]>(opening?.tasks ?? []);
  // The files each of the session's tasks left, for its report and its undo
  const [results, setResults] = useState<TaskResult[]>([]);
  const [progress, setProgress] = useState<TaskProgress[]>([]);
  // The session whose messages the window has read, so an empty one is told from one not read yet
  const [read, setRead] = useState<number | null>(opening ? session.id : null);
  // What 통역 has said so far, by session, wherever it is answering now
  const [streams, setStreams] = useState<ReadonlyMap<number, string>>(new Map());
  // An answer whose stream has ended stays until the record brings it back whole, so it never blinks away
  const [ended, setEnded] = useState<{ sessionId: number; text: string } | null>(null);
  const [queued, setQueued] = useState<Queued[]>([]);
  const nextId = useRef(0);
  const [sent, setSent] = useState(0);
  const [finding, setFinding] = useState(0);
  const root = useRef<HTMLDivElement>(null);

  // Ahead of the state, since several pieces can come before the next drawing
  const said = useRef(streams);
  const stream = (sessionId: number, text: string | undefined) => {
    const all = new Map(said.current);
    if (text === undefined) all.delete(sessionId);
    else all.set(sessionId, text);
    said.current = all;
    setStreams(all);
  };
  const saying = streams.get(session.id);
  const busy = saying !== undefined;

  useEffect(
    () =>
      onStream((ev) => {
        const text = said.current.get(ev.sessionId) ?? '';
        if (ev.done) setEnded({ sessionId: ev.sessionId, text });
        stream(ev.sessionId, ev.done ? undefined : text + (ev.delta ?? ''));
      }),
    [],
  );

  useEffect(() => {
    const id = session.id;
    const offMessages = follow(
      () => call('messages.list', { sessionId: id }),
      (m) => {
        setMessages((have) => keep(have, m, sameMessage));
        setRead(id);
        setEnded(null);
      },
      (topic) => topic === 'messages',
      id,
    );
    const offTasks = follow(
      () => call('tasks.list', { sessionId: id }),
      (next) => setTasks((have) => keep(have, next, sameTask)),
      (topic) => topic === 'tasks',
      id,
    );
    // Read apart, since git may still be keeping a stopped task's last version and its card must not wait for that
    const offResults = follow(
      () => call('tasks.results', { sessionId: id }),
      (r) => setResults((have) => keep(have, r, sameResult)),
      (topic) => topic === 'tasks',
      id,
    );
    const offProgress = follow(
      () => call('tasks.progress', { sessionId: id }),
      (next) => setProgress((have) => keep(have, next, sameProgress)),
      (topic) => topic === 'tasks' || topic === 'runs',
      id,
    );
    setFinding(0);
    // An answer under way since before this window listened is known only to the main process
    void call('messages.busy', { sessionId: id }).then((live) => live && stream(id, said.current.get(id) ?? ''));
    return () => {
      offMessages();
      offTasks();
      offResults();
      offProgress();
    };
  }, [session.id]);

  const cards = useMemo(() => messages.flatMap((m) => (m.question?.answer === null ? [m.question] : [])), [messages]);
  const waiting = cards.length > 0;
  useEffect(() => onWaiting(waiting), [waiting]);

  // The saved answer can land a moment before its stream says it is done; then it would show twice
  const last = messages.at(-1);
  const tail = saying ?? (ended?.sessionId === session.id ? ended.text : null);
  const landed = !!tail && last?.author === 'secretary' && last.text === tail;

  // Once 통역 is done, the oldest held message of a session goes; its answer holds the rest until it is done too
  useEffect(() => {
    const next = queued.find((q) => !streams.has(q.sessionId));
    if (next) sendQueued(next);
  }, [streams, queued]);

  // Shows the thinking state at once; a refused call never ends its stream, so that is cleared here
  function ask(sessionId: number, asking: Promise<unknown>, refused: () => void) {
    stream(sessionId, said.current.get(sessionId) ?? '');
    asking.catch(() => {
      stream(sessionId, undefined);
      refused();
    });
  }

  function dispatch(sessionId: number, text: string, images: Image[]) {
    ask(sessionId, call('messages.send', { sessionId, text, images }), () =>
      giveBack(sessionId, text, images, { key: 'chat.sendFailed' }),
    );
  }

  const sendQueued = useLatest((q: Queued) => {
    setQueued((qs) => qs.filter((x) => x.id !== q.id));
    dispatch(q.sessionId, q.text, q.images);
  });

  const send = useLatest((text: string, images: Image[], later: boolean) => {
    setSent((n) => n + 1);
    if (later && busy) setQueued((qs) => [...qs, { id: nextId.current++, sessionId: session.id, text, images }]);
    else dispatch(session.id, text, images);
  });

  const again = useLatest(() => {
    setSent((n) => n + 1);
    ask(session.id, call('messages.retry', { sessionId: session.id }), () => {});
  });

  const stop = useLatest(() => void call('messages.stop', { sessionId: session.id }));

  useEffect(() => {
    // Ctrl+F moves the caret in a Mac's text boxes
    const mac = navigator.platform.startsWith('Mac');
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== 'KeyF' || !(mac ? e.metaKey : e.ctrlKey) || e.shiftKey || e.altKey) return;
      // Only over the conversation: not under another tab, nor behind a dialog
      if (!root.current?.checkVisibility() || document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      e.preventDefault();
      setFinding((n) => n + 1);
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, []);

  const shown = cards.some((q) => q.id === show?.questionId);
  useEffect(() => {
    if (shown) showCard(show!.questionId);
  }, [shown, show]);

  const openLog = useLatest(onLog);
  const connect = useLatest(onConnect);
  const pickMode = useLatest(onMode);
  const closeFind = useCallback(() => setFinding(0), []);
  const queuedHere = useMemo(() => queued.filter((q) => q.sessionId === session.id), [queued, session.id]);
  const words = lang();
  return (
    <div className="chat" ref={root}>
      <TaskCards
        tasks={tasks}
        progress={progress}
        results={results}
        cards={cards}
        members={members}
        lang={words}
        onLog={openLog}
        onAnswer={showCard}
        onConnect={connect}
      />
      <div className="conversation">
        {read === session.id && !messages.length && !busy ? (
          <ChatStart sessionId={session.id} />
        ) : (
          <Messages
            sessionId={read}
            sent={sent}
            messages={messages}
            tasks={tasks}
            results={results}
            tail={landed ? null : tail}
            busy={busy}
            asking={cards.some((q) => q.taskId === null)}
            speaker={members.find((m) => m.base === 'interpreter')?.id}
            queued={queuedHere}
            lang={words}
            finding={finding}
            onFound={closeFind}
            onSendNow={sendQueued}
            onChanges={onChanges}
            onConnect={connect}
            onAgain={again}
          />
        )}
      </div>
      <Composer
        sessionId={session.id}
        busy={busy}
        mode={mode}
        commands={commands}
        lang={words}
        onMode={pickMode}
        onSend={send}
        onStop={stop}
      />
    </div>
  );
}
