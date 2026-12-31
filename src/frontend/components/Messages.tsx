import { Fragment, memo, useDeferredValue, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Message, Task } from '../../backend/domain/records';
import type { TaskResult } from '../../backend/app/tasks';
import type { Act } from '../../backend/domain/activity';
import { type Image, imageUrl } from '../../shared';
import { acting, say } from '../locale';
import { call, onActivity } from '../api';
import { clock, day, sameDay } from '../time';
import { useDraft, writeDraft } from '../drafts';
import { still, useStickToBottom } from '../stick';
import { type Key, t } from '../lang';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { Notice } from '../ui/Notice';
import { AnswerCard } from './AnswerCard';
import type { ChangesTarget } from './Changes';
import { imageSrc } from './Composer';
import { Find } from './Find';
import { DownIcon, UpIcon } from './Icons';
import { Inline, Markdown } from './Markdown';
import { Undo } from './Undo';

// Asks that suit any project, for a session with nothing in it yet
const STARTERS: Key[] = ['chat.start.explain', 'chat.start.test', 'chat.start.docs'];
// How long after the last time shown a message shows its own without being pointed at
const RUN = 5 * 60_000;

// An answer or a report that never came, by its code: how bad it is, and whether Connect or asking again can put it right
const FAILURES: Record<string, { tone: 'info' | 'wait' | 'bad'; connect?: boolean; again?: boolean }> = {
  'chat.noLogin': { tone: 'bad', connect: true, again: true },
  'chat.badKey': { tone: 'bad', connect: true, again: true },
  'chat.billing': { tone: 'bad', connect: true, again: true },
  'chat.overloaded': { tone: 'wait', again: true },
  'chat.limit': { tone: 'wait', again: true },
  'chat.error': { tone: 'bad', again: true },
  'chat.stopped': { tone: 'info' },
  // The app was closed: what it cut is told apart from what the crew says, and a report that was ready can still come
  'chat.restarted': { tone: 'info', again: true },
  'chat.untold': { tone: 'info', again: true },
};

// A message held back until 리드 is done answering
export type Queued = { id: number; sessionId: number; text: string; images: Image[] };

type Ways = {
  onTask: (taskId: number) => void;
  onChanges: (target: ChangesTarget) => void;
  onConnect: () => void;
  onAgain: () => void;
};

// What a session with nothing in it yet shows: what to do, and a few asks to start from
export function ChatStart({ sessionId }: { sessionId: number }) {
  const { text } = useDraft(sessionId);
  return (
    <div className="chat-start">
      <div className="chat-start-body">
        <h2>{t('chat.start.title')}</h2>
        <p>{t('chat.start.how')}</p>
        {STARTERS.map((key) => (
          <Button
            key={key}
            size="lg"
            wrap
            // Words of the user's own in the box are never replaced
            disabled={!!text.trim() && !STARTERS.some((k) => t(k) === text)}
            onClick={() => {
              // Into the box rather than sent, so the user can make it their own first
              writeDraft(sessionId, { text: t(key) });
              document.getElementById('composer-text')?.focus();
            }}
          >
            {t(key)}
          </Button>
        ))}
      </div>
    </div>
  );
}

export function Messages({
  sessionId,
  sent,
  messages,
  tasks,
  results,
  tail,
  busy,
  asking,
  speaker,
  queued,
  lang,
  finding,
  onFound,
  onSendNow,
  ...ways
}: {
  // The session the messages are of, which is a moment behind the one picked
  sessionId: number | null;
  // Counts what the user sent, which the list then goes down to
  sent: number;
  messages: Message[];
  tasks: Task[];
  results: TaskResult[];
  // The answer coming in; null when there is none to show
  tail: string | null;
  busy: boolean;
  // 리드's own card waits for the user, so nothing is being thought about
  asking: boolean;
  speaker: number | undefined;
  queued: Queued[];
  lang: string;
  // Counts how often the search was asked for; 0 while it is closed
  finding: number;
  onFound: () => void;
  onSendNow: (q: Queued) => void;
} & Ways) {
  const { ref, onScroll, stick, unstick, away } = useStickToBottom<HTMLDivElement>([sessionId]);
  useLayoutEffect(() => {
    if (sent) stick();
  }, [sent, stick]);
  // An earlier question of the user's is above, and the way back to it is worth a button: none is in sight, as in the
  // middle of a long answer, or the user has scrolled up to read
  const [earlier, setEarlier] = useState(false);
  const above = () => {
    const box = ref.current!.getBoundingClientRect();
    const tops = [...ref.current!.querySelectorAll('.message.user:not(.queued)')].map(
      (el) => el.getBoundingClientRect().top,
    );
    const last = tops.findLastIndex((top) => top < box.top - 1);
    return { by: last < 0 ? null : tops[last] - box.top, inSight: tops[last + 1] < box.bottom };
  };
  const look = () => {
    const { by, inSight } = above();
    const { scrollHeight, scrollTop, clientHeight } = ref.current!;
    setEarlier(by !== null && (!inSight || scrollHeight - scrollTop - clientHeight > clientHeight));
  };
  // A session opens on its newest rows, down from the oldest card still waiting; the rest come right after, above them
  const drawn = useDeferredValue(sessionId, null);
  const card = messages.findIndex((m) => m.question?.answer === null);
  const newest = Math.max(0, messages.length - NEWEST);
  const from = drawn === sessionId ? 0 : card < 0 ? newest : Math.min(card, newest);
  useEffect(look, [messages, from]);

  function goEarlier() {
    const { by } = above();
    if (by === null) return;
    unstick();
    // A little lower than the edge, which fades
    ref.current!.scrollBy({ top: by - 24, behavior: still() ? 'instant' : 'smooth' });
  }

  return (
    <>
      {/* A log, so a screen reader hears what comes in; words still streaming wait until they are whole */}
      <div
        ref={ref}
        className="messages"
        role="log"
        aria-busy={busy}
        aria-label={t('tab.chat')}
        onScroll={() => {
          onScroll();
          look();
        }}
      >
        <Rows messages={messages} from={from} tasks={tasks} results={results} idle={!busy} lang={lang} {...ways} />
        {tail !== null && <Pending text={tail} quiet={asking || !busy} speaker={speaker} />}
        {queued.map((q) => (
          <div key={q.id} className="message user queued" role="group" aria-label={t('chat.queued')}>
            <div className="bubble">
              <Pictures srcs={q.images.map(imageSrc)} />
              {q.text}
            </div>
            <Button variant="link" tone="muted" size="sm" onClick={() => onSendNow(q)}>
              {t('chat.sendNow')}
            </Button>
          </div>
        ))}
      </div>
      {finding > 0 && <Find list={ref} asked={finding} words={messages} onMove={unstick} onClose={onFound} />}
      <div className="chat-jumps">
        {earlier && (
          <Button size="md" iconOnly aria-label={t('chat.earlier')} title={t('chat.earlier')} onClick={goEarlier}>
            <UpIcon />
          </Button>
        )}
        {away && (
          <Button size="md" iconOnly aria-label={t('chat.latest')} title={t('chat.latest')} onClick={stick}>
            <DownIcon />
          </Button>
        )}
      </div>
    </>
  );
}

// More than the tallest window shows at once
const NEWEST = 40;

// The messages as they stand in the record; a row is drawn again only when something in it changed
const Rows = memo(function Rows({
  messages,
  from,
  tasks,
  results,
  idle,
  lang,
  ...ways
}: {
  messages: Message[];
  from: number;
  tasks: Task[];
  results: TaskResult[];
  idle: boolean;
  lang: string;
} & Ways) {
  const titles = new Map(tasks.map((task) => [task.id, task.title]));
  const kept = new Map(results.map((r) => [r.taskId, r]));
  let shown = 0;
  return messages.map((m, i) => {
    const at = Date.parse(m.createdAt);
    // A conversation all of today needs no date
    const turned = !sameDay(i ? messages[i - 1].createdAt : new Date(), m.createdAt);
    const timed = turned || at - shown >= RUN;
    if (timed) shown = at;
    if (i < from) return null;
    return (
      <Fragment key={m.id}>
        {turned && <p className="day">{day(m.createdAt)}</p>}
        <Row
          message={m}
          timed={timed}
          title={(m.taskId && titles.get(m.taskId)) || ''}
          result={m.taskId ? kept.get(m.taskId) : undefined}
          offer={idle && i === messages.length - 1}
          lang={lang}
          {...ways}
        />
      </Fragment>
    );
  });
});

// lang is not read here: the words in a row come from it, so a new one must draw the row again
const Row = memo(function Row({
  message: m,
  timed,
  title,
  result,
  offer,
  lang,
  onTask,
  onChanges,
  onConnect,
  onAgain,
}: {
  message: Message;
  // Shows its time without being pointed at
  timed: boolean;
  title: string;
  result: TaskResult | undefined;
  // The last word of the session, so a failure still has its way out
  offer: boolean;
  lang: string;
} & Ways) {
  const text = m.say ? say(m.say) : m.text;
  const failure = m.say && FAILURES[m.say.code];
  const time = (
    <time className="message-time" dateTime={m.createdAt}>
      {clock(m.createdAt)}
    </time>
  );
  // Only two people talk here, so the side a bubble sits on says who said it: me right, 리드 left
  return (
    <div
      className={`message ${m.author}`}
      data-timed={timed || undefined}
      role="group"
      aria-label={m.author === 'user' ? t('chat.me') : t('chat.interpreter')}
    >
      {m.question ? (
        <AnswerCard question={m.question} lang={lang} />
      ) : failure ? (
        <Notice
          tone={failure.tone}
          actions={
            offer &&
            failure.again &&
            // With only tasks cut, no answer is missing
            m.say!.answer !== false && (
              <>
                {failure.connect && (
                  <Button size="sm" onClick={onConnect}>
                    {t('chat.connect')}
                  </Button>
                )}
                <Button size="sm" onClick={onAgain}>
                  {t('chat.again')}
                </Button>
              </>
            )
          }
        >
          {text}
        </Notice>
      ) : (
        <div className="bubble">
          {m.imageCount > 0 && (
            <Pictures srcs={Array.from({ length: m.imageCount }, (_, n) => imageUrl(m.id, n, m.createdAt))} />
          )}
          {/* The user's own words stay as typed; only what the crew writes is laid out */}
          {text && (m.author === 'user' ? <Inline text={text} /> : <Markdown text={text} />)}
          {result && <ReportFiles result={result} title={title} onChanges={onChanges} />}
        </div>
      )}
      {m.author === 'secretary' && !m.question && !failure && text ? (
        <div className="message-foot">
          <CopyAnswer text={text} />
          {m.taskId !== null && title && (
            <Button variant="link" size="sm" onClick={() => onTask(m.taskId!)}>
              {t('task.show')}
            </Button>
          )}
          {time}
        </div>
      ) : (
        time
      )}
    </div>
  );
});

// The answer coming in: its words so far and, while no new ones come, what 리드 is doing
function Pending({ text, quiet, speaker }: { text: string; quiet: boolean; speaker: number | undefined }) {
  const words = useRef(text);
  words.current = text;
  // An act holds until more words follow it
  const [seen, setSeen] = useState<{ act: Act; after: string } | null>(null);
  useEffect(
    () =>
      onActivity((ev) => {
        if (ev.memberId === speaker && ev.taskId === null) setSeen({ act: ev.act, after: words.current });
      }),
    [speaker],
  );
  const act = seen?.after === text ? seen.act : null;
  const doing = !quiet && (act || !text);
  if (!text && !doing) return null;
  return (
    <div className="message secretary" data-pending role="group" aria-label={t('chat.interpreter')}>
      <div className="bubble">
        {text && <Markdown text={text} />}
        {doing && <p className="doing">{act ? acting(act) : t('act.think')}</p>}
      </div>
    </div>
  );
}

function Pictures({ srcs }: { srcs: string[] }) {
  if (!srcs.length) return null;
  return (
    <div className="pictures">
      {srcs.map((s, n) => (
        <img key={n} src={s} alt={t('chat.sentPicture', { n: n + 1 })} loading="lazy" />
      ))}
    </div>
  );
}

// Under a finished answer: one icon that puts the words on the clipboard, then says so for a moment
function CopyAnswer({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const copy = () => {
    call('clipboard.write', { text }).then(
      () => {
        setCopied(true);
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(false), 1500);
      },
      () => {},
    );
  };
  return (
    <Button
      variant="quiet"
      size="md"
      iconOnly
      bare
      className="copy-answer"
      data-copied={copied || undefined}
      aria-label={t(copied ? 'chat.copied' : 'chat.copy')}
      title={t(copied ? 'chat.copied' : 'chat.copy')}
      onClick={copy}
    >
      {copied ? (
        <svg viewBox="0 0 20 20" aria-hidden="true">
          <path
            d="M3.5 10.5l4.5 4.5 8.5-9.5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      ) : (
        <svg viewBox="0 0 20 20" aria-hidden="true">
          {/* Two sheets filling the box, so the icon reads at the size of the buttons beside the chat */}
          <rect x="7" y="7" width="10.5" height="10.5" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
          <path
            d="M13 2.5H4A1.5 1.5 0 0 0 2.5 4v9"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
        </svg>
      )}
    </Button>
  );
}

// Under a finished task's report: the files it changed, each opening its diff, and the undo or, once undone, the way back
export function ReportFiles({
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
    <div className="report-files">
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
      {!kept && <p className="report-note">{t('diff.noGit')}</p>}
    </div>
  );
}
