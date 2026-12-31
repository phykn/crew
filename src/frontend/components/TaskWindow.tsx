import { type ReactNode, useEffect, useLayoutEffect, useState } from 'react';
import type { BoardTask, TalkLine, TaskTalk } from '../../backend/app/talk';
import type { TaskResult } from '../../backend/app/tasks';
import type { CrewMember } from '../../backend/domain/crew';
import { MAX_MESSAGE } from '../../shared';
import { call, follow } from '../api';
import { giveBack, useDraft, writeDraft } from '../drafts';
import { lang, t } from '../lang';
import { roleName, say } from '../locale';
import { useStickToBottom } from '../stick';
import { clock } from '../time';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { TextArea } from '../ui/Field';
import { Fold } from '../ui/Fold';
import { AnswerCard, showCard } from './AnswerCard';
import type { ChangesTarget } from './Changes';
import { DownIcon, MemberDot } from './Icons';
import { HandbackView, hasDetail, type Logged } from './Log';
import { Inline, Markdown } from './Markdown';
import { TaskCard, useSeen } from './TaskCard';

// A task's own window: what was asked, what each member handed in, and a place to talk to whoever works on it
export function TaskWindow({
  projectId,
  task,
  members,
  show,
  onLog,
  onChanges,
  onConnect,
  onWorkflow,
}: {
  projectId: number;
  task: BoardTask;
  members: CrewMember[];
  // The card a notification or a click in the camp was about
  show: { questionId: number } | null;
  onLog: (taskId: number) => void;
  onChanges: (target: ChangesTarget) => void;
  onConnect: () => void;
  onWorkflow: (kind: string) => void;
}) {
  const [talk, setTalk] = useState<TaskTalk | null>(null);
  const [result, setResult] = useState<TaskResult>();
  const seen = useSeen();
  const { ref, onScroll, stick, away } = useStickToBottom<HTMLDivElement>([!talk]);
  useEffect(() => {
    const offTalk = follow(
      () => call('talk.read', { taskId: task.id }),
      setTalk,
      (topic) => topic === 'tasks' || topic === 'messages',
      task.sessionId,
    );
    const offResult = follow(
      () => call('tasks.results', { sessionId: task.sessionId }),
      (all) => setResult(all.find((r) => r.taskId === task.id)),
      (topic) => topic === 'tasks',
      task.sessionId,
    );
    return () => {
      offTalk();
      offResult();
    };
  }, [task.id, task.sessionId]);
  const asked = talk?.cards.some((q) => q.id === show?.questionId);
  useEffect(() => {
    if (asked) showCard(show!.questionId);
  }, [asked, show]);
  const [sent, setSent] = useState(0);
  useLayoutEffect(() => {
    if (sent) stick();
  }, [sent, stick]);

  return (
    <div className="chat task-window">
      <TaskCard
        projectId={projectId}
        task={task}
        result={result}
        members={members}
        seen={seen}
        onLog={onLog}
        onChanges={onChanges}
        onConnect={onConnect}
        onWorkflow={onWorkflow}
      />
      <div className="conversation">
        <div
          ref={ref}
          className="messages"
          role="log"
          aria-busy={!!talk?.answering}
          aria-label={t('talk.title', { title: task.title })}
          onScroll={onScroll}
        >
          {talk?.lines.map((line) => (
            <Line key={line.id} line={line} task={task} onChanges={onChanges} />
          ))}
          {talk?.cards.map((q) => (
            <div key={q.id} className="message secretary">
              <AnswerCard question={q} lang={lang()} />
            </div>
          ))}
          {talk?.answering && (
            <div className="message secretary" data-pending>
              <Speaker {...talk.answering} />
              <div className="bubble">
                <p className="doing">{t('talk.answering')}</p>
              </div>
            </div>
          )}
        </div>
        {away && (
          <div className="chat-jumps">
            <Button size="md" iconOnly aria-label={t('chat.latest')} title={t('chat.latest')} onClick={stick}>
              <DownIcon />
            </Button>
          </div>
        )}
      </div>
      <TalkBox taskId={task.id} onSent={() => setSent((n) => n + 1)} />
    </div>
  );
}

function Speaker({
  base,
  nickname,
  step,
  children,
}: {
  base: string;
  nickname: string;
  step?: string;
  children?: ReactNode;
}) {
  return (
    <p className="talk-who">
      <MemberDot base={base} />
      <b>{nickname}</b>
      <span className="muted">{step ?? roleName(base)}</span>
      {children}
    </p>
  );
}

function Line({
  line,
  task,
  onChanges,
}: {
  line: TalkLine;
  task: BoardTask;
  onChanges: (target: ChangesTarget) => void;
}) {
  const time = (
    <time className="message-time" dateTime={line.at}>
      {clock(line.at)}
    </time>
  );
  if (line.kind === 'card')
    return (
      <div className="message secretary">
        <AnswerCard question={line.question} lang={lang()} />
      </div>
    );
  if (line.kind === 'news') return <p className="talk-news">{say(line.say)}</p>;
  if (line.kind === 'user')
    return (
      <div className="message user" role="group" aria-label={t('chat.me')}>
        <div className="bubble">
          <Inline text={line.text} />
        </div>
        {time}
      </div>
    );
  const who = line.kind === 'request' ? null : line.who;
  const name = who?.nickname ?? t('chat.interpreter');
  if (line.kind !== 'step')
    return (
      <div className="message secretary" role="group" aria-label={name}>
        <Speaker base={who?.base ?? 'interpreter'} nickname={name} step={who ? undefined : t('talk.asked')} />
        <div className="bubble">
          <Markdown text={line.text} />
        </div>
        {time}
      </div>
    );
  const hb = line.result as Logged;
  return (
    <div className="message secretary" role="group" aria-label={name}>
      <Speaker base={line.who.base} nickname={name} step={line.step}>
        {hb.verdict && (
          <Badge tone={hb.verdict === 'pass' ? 'ok' : 'wait'}>
            {t(hb.verdict === 'pass' ? 'talk.pass' : 'mark.rework')}
          </Badge>
        )}
      </Speaker>
      <div className="bubble">
        <Markdown text={hb.summary} />
        {hasDetail(hb) && (
          <Fold label={t('talk.detail')}>
            <HandbackView
              hb={hb}
              onFile={
                hb.version
                  ? (file) =>
                      onChanges({ taskId: task.id, title: task.title, versionId: hb.version!, file, files: hb.files })
                  : null
              }
            />
          </Fold>
        )}
      </div>
      {time}
    </div>
  );
}

// The message box of a task's window; words only, since pictures and modes belong to the talk with the lead
function TalkBox({ taskId, onSent }: { taskId: number; onSent: () => void }) {
  const place = `task-${taskId}` as const;
  const { text: draft, note } = useDraft(place);
  const text = draft.trim();
  const long = text.length > MAX_MESSAGE;
  function send() {
    if (!text || long) return;
    writeDraft(place, { text: '', note: null });
    call('talk.say', { taskId, text }).catch(() => giveBack(place, text, [], { key: 'chat.sendFailed' }));
    onSent();
  }
  const notice = long
    ? t('chat.tooLong', { n: text.length.toLocaleString(), max: MAX_MESSAGE.toLocaleString() })
    : note && t(note.key, note.vars);
  return (
    <form
      className="composer"
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      {notice && (
        <p className="composer-notice" role="status">
          {notice}
        </p>
      )}
      <div className="talk-box">
        <TextArea
          id="task-text"
          bare
          className="composer-text"
          value={draft}
          placeholder={t('talk.placeholder')}
          aria-label={t('talk.message')}
          rows={1}
          onChange={(e) => writeDraft(place, { text: e.target.value })}
          onKeyDown={(e) => {
            // Keys that end a Korean syllable still being composed belong to the input method
            if (e.nativeEvent.isComposing || e.key !== 'Enter' || e.shiftKey) return;
            e.preventDefault();
            send();
          }}
        />
        <Button
          type="submit"
          variant="primary"
          size="lg"
          iconOnly
          aria-label={t('chat.send')}
          title={t('chat.send')}
          disabled={!text || long}
        >
          <svg viewBox="0 0 20 20" aria-hidden="true">
            <path d="M3 3l15 7-15 7 2.5-7z" fill="currentColor" />
          </svg>
        </Button>
      </div>
    </form>
  );
}
