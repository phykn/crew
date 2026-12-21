import { useEffect, useRef, useState } from 'react';
import { call } from '../api';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { Dialog, DialogActions, DialogClose, DialogHead, DialogTitle } from '../ui/Dialog';
import { Empty } from '../ui/Empty';
import { TextArea } from '../ui/Field';
import { t } from '../lang';

export type ChangesTarget = { taskId: number; title: string; versionId: number; file: string };
type Change = Awaited<ReturnType<typeof call<'changes.file'>>>;
type Note = { file: string; from: number; to: number; text: string };
type Lines = { from: number; to: number };

// The diff lines the user's selection overlaps by a character or more, by their place in the diff; none across a hunk
function selectedLines(diff: HTMLElement | null, kinds: string[]): Lines | null {
  const sel = window.getSelection();
  if (!diff || !sel || sel.isCollapsed || !sel.rangeCount) return null;
  const range = sel.getRangeAt(0);
  const picked = [...diff.querySelectorAll<HTMLElement>('.diff-line')].flatMap((el) => {
    const line = document.createRange();
    line.selectNodeContents(el);
    const overlaps =
      range.compareBoundaryPoints(Range.START_TO_END, line) > 0 &&
      range.compareBoundaryPoints(Range.END_TO_START, line) < 0;
    return overlaps ? [Number(el.dataset.n)] : [];
  });
  if (!picked.length) return null;
  const from = Math.min(...picked);
  const to = Math.max(...picked);
  return kinds.slice(from, to + 1).includes('hunk') ? null : { from, to };
}

const STATUS = {
  added: { label: 'diff.added', tone: 'ok' },
  deleted: { label: 'diff.deleted', tone: 'bad' },
  changed: { label: 'diff.changed', tone: 'wait' },
} as const;

// One file's diff in a popup over the window; the crew keeps working while it is open
export function Changes({
  target,
  waiting,
  onClose,
  onChat,
}: {
  target: ChangesTarget | null;
  waiting: boolean;
  onClose: () => void;
  onChat: () => void;
}) {
  // undefined while the diff is being read; null when git kept nothing for it
  const [change, setChange] = useState<Change | undefined>(undefined);
  // Notes wait here, by task and version, while the user opens the task's other files; the popup stays mounted when closed
  const [notes, setNotes] = useState<Record<string, Note[]>>({});
  const [picked, setPicked] = useState<Lines | null>(null);
  const [writing, setWriting] = useState<Lines | null>(null);
  const [text, setText] = useState('');
  const [refused, setRefused] = useState(false);
  const diffRef = useRef<HTMLDivElement>(null);
  const key = target ? `${target.taskId}:${target.versionId}` : '';
  const mine = notes[key] ?? [];

  useEffect(() => {
    setChange(undefined);
    setWriting(null);
    setPicked(null);
    setText('');
    setRefused(false);
    if (!target) return;
    // A diff read for the file opened before this one is dropped
    let live = true;
    void call('changes.file', target).then((c) => live && setChange(c));
    return () => {
      live = false;
    };
  }, [target]);

  // A drag may end outside the diff, so the selection is read wherever it settles
  const lines = change?.diff.lines;
  useEffect(() => {
    if (!lines) return;
    const kinds = lines.map((l) => l.kind);
    const read = () => setPicked(selectedLines(diffRef.current, kinds));
    document.addEventListener('selectionchange', read);
    return () => document.removeEventListener('selectionchange', read);
  }, [lines]);

  const d = change?.diff;

  function add() {
    if (!target || !writing || !text.trim()) return;
    setNotes({ ...notes, [key]: [...mine, { file: target.file, ...writing, text: text.trim() }] });
    setWriting(null);
    setText('');
  }

  async function send() {
    if (!target) return;
    const sent = await call('tasks.notes', { taskId: target.taskId, versionId: target.versionId, notes: mine }).catch(
      () => false,
    );
    if (!sent) return setRefused(true);
    setNotes({ ...notes, [key]: [] });
    onClose();
  }

  return (
    <Dialog
      open={!!target}
      // With words in the note box, leaves the box and keeps them, rather than lose them with the popup
      onClose={() => (writing && text.trim() ? setWriting(null) : onClose())}
      className="changes"
    >
      <DialogHead>
        <div className="changes-name">
          <DialogTitle>
            <code>{target?.file}</code>
          </DialogTitle>
          {change && (
            <>
              <Badge tone={STATUS[change.diff.status].tone}>{t(STATUS[change.diff.status].label)}</Badge>
              <Badge>{change.label}</Badge>
              <span className="muted changes-task">{target?.title}</span>
            </>
          )}
        </div>
        {waiting && (
          <Button variant="primary" onClick={onChat}>
            {t('diff.answer')}
          </Button>
        )}
        <DialogClose />
      </DialogHead>
      <div ref={diffRef} className="diff" aria-label={t('diff.label')} tabIndex={0}>
        {change === undefined && <Empty>{t('diff.loading')}</Empty>}
        {change === null && <Empty>{t('diff.none')}</Empty>}
        {d?.binary && <Empty>{t('diff.binary')}</Empty>}
        {d?.lines.map((l, n) => (
          <div
            key={n}
            className="diff-line"
            data-kind={l.kind}
            data-n={n}
            // The box takes the focus, and the selection with it, so the lines it is about stay marked
            data-noted={(writing && n >= writing.from && n <= writing.to) || undefined}
          >
            {l.kind === 'add' ? '+' : l.kind === 'del' ? '-' : l.kind === 'same' ? ' ' : ''}
            {l.text}
          </div>
        ))}
        {d?.cut && <Empty>{t('diff.cut')}</Empty>}
      </div>
      {(mine.length > 0 || (d && !d.binary)) && (
        <div className="diff-notes">
          {mine.map((note, n) => (
            <div key={n} className="diff-note">
              <code>{t('notes.lines', { file: note.file, n: note.to - note.from + 1 })}</code>
              <span className="diff-note-text">{note.text}</span>
              <Button
                variant="link"
                tone="muted"
                size="sm"
                onClick={() => setNotes({ ...notes, [key]: mine.filter((_, m) => m !== n) })}
              >
                {t('notes.remove')}
              </Button>
            </div>
          ))}
          {writing ? (
            <>
              <TextArea
                className="diff-note-write"
                autoFocus
                rows={3}
                value={text}
                aria-label={t('notes.placeholder')}
                placeholder={t('notes.placeholder')}
                onChange={(e) => setText(e.target.value)}
              />
              <DialogActions>
                <Button
                  onClick={() => {
                    setWriting(null);
                    setText('');
                  }}
                >
                  {t('action.cancel')}
                </Button>
                <Button variant="primary" disabled={!text.trim()} onClick={add}>
                  {t('notes.add')}
                </Button>
              </DialogActions>
            </>
          ) : (
            <DialogActions>
              {refused && <span className="muted">{t('notes.refused')}</span>}
              {d && !d.binary && !picked && !refused && <span className="muted">{t('notes.hint')}</span>}
              {d && !d.binary && (
                <Button disabled={!picked} onClick={() => setWriting(picked)}>
                  {t('notes.pick')}
                </Button>
              )}
              {mine.length > 0 && (
                <Button variant="primary" onClick={() => void send()}>
                  {t('notes.send', { n: mine.length })}
                </Button>
              )}
            </DialogActions>
          )}
        </div>
      )}
    </Dialog>
  );
}
