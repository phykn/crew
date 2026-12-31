import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { lineNumbers } from '../../shared';
import { call } from '../api';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { Choice } from '../ui/Choice';
import { Dialog, DialogActions, DialogClose, DialogHead, DialogTitle } from '../ui/Dialog';
import { Empty } from '../ui/Empty';
import { TextArea } from '../ui/Field';
import { DownIcon, UpIcon } from './Icons';
import { t } from '../lang';

// files: everything the version changed, so the others can be reached from the one opened
export type ChangesTarget = { taskId: number; title: string; versionId: number; file: string; files: string[] };
type Change = Awaited<ReturnType<typeof call<'changes.file'>>>;
type DiffLine = NonNullable<Change>['diff']['lines'][number];
type Count = Awaited<ReturnType<typeof call<'changes.list'>>>[number];
type Lines = { from: number; to: number };
// n: the lines' numbers as the diff shows them
type Place = Lines & { file: string; n: string };
type Note = Place & { text: string };

// The first line that passes, when every line after one that passes does too
function first(lines: HTMLElement[], passes: (line: Range) => boolean) {
  let [low, high] = [0, lines.length];
  while (low < high) {
    const mid = (low + high) >> 1;
    const line = document.createRange();
    line.selectNodeContents(lines[mid]);
    if (passes(line)) high = mid;
    else low = mid + 1;
  }
  return low;
}

// The diff lines the user's selection overlaps by a character or more, by their place in the diff; across when lines the diff leaves out lie between.
// Searched by halves, since a drag asks on every move and a diff has thousands of lines
function selectedLines(lines: HTMLElement[]): Lines | 'across' | null {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
  const range = sel.getRangeAt(0);
  const start = first(lines, (line) => range.compareBoundaryPoints(Range.END_TO_START, line) < 0);
  const end = first(lines, (line) => range.compareBoundaryPoints(Range.START_TO_END, line) <= 0) - 1;
  if (start > end) return null;
  if (lines.slice(start, end + 1).some((l) => l.dataset.kind === 'hunk')) return start === end ? null : 'across';
  return { from: Number(lines[start].dataset.n), to: Number(lines[end].dataset.n) };
}

const same = (a: Lines | 'across' | null, b: Lines | 'across' | null) =>
  a === b || (!!a && !!b && a !== 'across' && b !== 'across' && a.from === b.from && a.to === b.to);

const STATUS = {
  added: { label: 'diff.added', tone: 'ok' },
  deleted: { label: 'diff.deleted', tone: 'bad' },
  changed: { label: 'diff.changed', tone: 'wait' },
} as const;

// What a version changed, file by file, in a popup over the window; the crew keeps working while it is open
export function Changes({
  target,
  waiting,
  onClose,
  onAnswer,
}: {
  target: ChangesTarget | null;
  waiting: boolean;
  onClose: () => void;
  onAnswer: () => void;
}) {
  const [file, setFile] = useState('');
  // Each file's diff once read; null when git kept nothing for it
  const [read, setRead] = useState<Record<string, Change>>({});
  const [counts, setCounts] = useState<Record<string, Count>>({});
  // Notes wait here, by task and version, while the user opens the task's other files; the popup stays mounted when closed
  const [notes, setNotes] = useState<Record<string, Note[]>>({});
  const [picked, setPicked] = useState<Lines | 'across' | null>(null);
  // The note box stays while other files are looked at, so it names the lines it is about
  const [writing, setWriting] = useState<Place | null>(null);
  const [text, setText] = useState('');
  const [refused, setRefused] = useState(false);
  // A note picked from the list, whose lines are brought into view once its file shows
  const [wanted, setWanted] = useState<Note | null>(null);
  const diffRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const key = target ? `${target.taskId}:${target.versionId}` : '';
  const mine = notes[key] ?? NONE;
  const files = target?.files ?? [];
  const at = files.indexOf(file);
  const change = read[file];

  useEffect(() => {
    setFile(target?.file ?? '');
    setRead({});
    setCounts({});
    setWriting(null);
    setText('');
    setRefused(false);
    if (!target || target.files.length < 2) return;
    let live = true;
    call('changes.list', target).then(
      (list) => live && setCounts(Object.fromEntries(list.map((c) => [c.file, c]))),
      // The files can still be read one by one
      () => {},
    );
    return () => {
      live = false;
    };
  }, [target]);

  useEffect(() => {
    setPicked(null);
    if (!target || !file) return;
    let live = true;
    void (async () => {
      // The files on either side are read ahead, so going through them does not wait
      for (const next of [file, files[at + 1], files[at - 1]]) {
        if (!live) return;
        if (!next || next in read) continue;
        const got = await call('changes.file', { ...target, file: next }).catch(() => null);
        // A diff read for another version than the one open now is dropped
        if (live) setRead((all) => ({ ...all, [next]: got }));
      }
    })();
    return () => {
      live = false;
    };
  }, [target, file]);

  // A drag may end outside the diff, so the selection is read wherever it settles
  const lines = change?.diff.lines;
  useEffect(() => {
    if (!lines) return;
    const shown = [...(diffRef.current?.querySelectorAll<HTMLElement>('.diff-line') ?? [])];
    const settle = () =>
      setPicked((old) => {
        const now = selectedLines(shown);
        return same(old, now) ? old : now;
      });
    document.addEventListener('selectionchange', settle);
    return () => document.removeEventListener('selectionchange', settle);
  }, [lines]);

  // From the list the focus goes along, so the arrows keep going
  function step(by: number, focus = false) {
    const next = files[at + by];
    if (!next) return;
    setFile(next);
    const row = listRef.current?.children[at + by]?.firstElementChild as HTMLElement | null | undefined;
    row?.scrollIntoView({ block: 'nearest' });
    if (focus) row?.focus();
  }
  useEffect(() => {
    if (!target) return;
    const press = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || (e.target as Element).closest('input, textarea')) return;
      // By the key's place, since a Korean layout may give another letter
      if (e.code === 'BracketLeft') step(-1);
      if (e.code === 'BracketRight') step(1);
    };
    window.addEventListener('keydown', press);
    return () => window.removeEventListener('keydown', press);
  }, [target, file]);

  useEffect(() => {
    if (!wanted || !lines || wanted.file !== file) return;
    diffRef.current?.querySelector(`[data-n="${wanted.from}"]`)?.scrollIntoView({ block: 'center' });
    setWanted(null);
  }, [wanted, lines, file]);

  function look(note: Note) {
    setFile(note.file);
    setWanted(note);
  }

  const d = change?.diff;
  const marked = useMemo(
    () => [...mine, ...(writing ? [writing] : [])].filter((n) => n.file === file),
    [mine, writing, file],
  );

  function write() {
    if (!picked || picked === 'across' || !lines) return;
    const numbers = lineNumbers(lines);
    const [from, to] = [picked.from, picked.to].map((n) => numbers[n].after ?? numbers[n].before);
    setWriting({ file, ...picked, n: from === to ? `${from}` : `${from}–${to}` });
  }

  function add() {
    if (!writing || !text.trim()) return;
    setNotes({ ...notes, [key]: [...mine, { ...writing, text: text.trim() }] });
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

  const total = Object.values(counts).reduce((a, c) => ({ added: a.added + c.added, removed: a.removed + c.removed }), {
    added: 0,
    removed: 0,
  });
  return (
    <Dialog
      open={!!target}
      size="lg"
      keepFocus
      // With words in the note box, leaves the box and keeps them, rather than lose them with the popup
      onClose={() => (writing && text.trim() ? setWriting(null) : onClose())}
      className="changes"
    >
      <DialogHead>
        <div className="changes-name">
          <DialogTitle>
            <FilePath file={file} />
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
          <Button variant="primary" onClick={onAnswer}>
            {t('diff.answer')}
          </Button>
        )}
        <DialogClose />
      </DialogHead>
      <div className="changes-body">
        {at >= 0 && files.length > 1 && (
          <nav className="changes-files" aria-label={t('diff.files')}>
            <div className="changes-nav">
              <div className="changes-pick">
                <Choice
                  wide
                  label={t('diff.files')}
                  value={file}
                  title={file}
                  options={files.map((f) => ({
                    value: f,
                    label: nameOf(f),
                    hint: [folderOf(f), counts[f] && sizeText(counts[f])].filter(Boolean).join(' '),
                  }))}
                  onChange={setFile}
                />
              </div>
              <span className="changes-at">{t('diff.at', { n: at + 1, all: files.length })}</span>
              <span className="changes-total">
                <Size {...total} />
              </span>
              <Button
                size="sm"
                iconOnly
                aria-label={t('diff.previous')}
                title={`${t('diff.previous')} [`}
                disabled={at === 0}
                onClick={() => step(-1)}
              >
                <UpIcon />
              </Button>
              <Button
                size="sm"
                iconOnly
                aria-label={t('diff.next')}
                title={`${t('diff.next')} ]`}
                disabled={at === files.length - 1}
                onClick={() => step(1)}
              >
                <DownIcon />
              </Button>
            </div>
            <ul
              ref={listRef}
              className="changes-list"
              onKeyDown={(e) => {
                const by = { ArrowUp: -1, ArrowDown: 1 }[e.key];
                if (!by) return;
                e.preventDefault();
                step(by, true);
              }}
            >
              {files.map((f) => (
                <FileRow
                  key={f}
                  file={f}
                  count={counts[f]}
                  notes={mine.filter((n) => n.file === f).length}
                  current={f === file}
                  onOpen={() => setFile(f)}
                />
              ))}
            </ul>
          </nav>
        )}
        <div key={file} ref={diffRef} className="diff" role="region" aria-label={t('diff.label')} tabIndex={0}>
          {change === undefined && <Empty>{t('diff.loading')}</Empty>}
          {change === null && <Empty>{t('diff.none')}</Empty>}
          {d?.binary && <Empty>{t('diff.binary')}</Empty>}
          {d && !d.binary && !d.lines.length && <Empty>{t('diff.empty')}</Empty>}
          {d && <DiffLines lines={d.lines} marked={marked} />}
          {d?.cut && <Empty>{t('diff.cut')}</Empty>}
        </div>
      </div>
      {(mine.length > 0 || writing || (d && !d.binary)) && (
        <div className="diff-notes">
          {mine.length > 0 && (
            <ul className="diff-note-list" aria-label={t('notes.list')}>
              {mine.map((note, n) => (
                <li key={n} className="diff-note">
                  <Button variant="link" size="sm" title={note.file} onClick={() => look(note)}>
                    {t('notes.lines', { file: nameOf(note.file), n: note.n })}
                  </Button>
                  <span className="diff-note-text">{note.text}</span>
                  <Button
                    variant="link"
                    tone="muted"
                    size="sm"
                    onClick={() => setNotes({ ...notes, [key]: mine.filter((_, m) => m !== n) })}
                  >
                    {t('notes.remove')}
                  </Button>
                </li>
              ))}
            </ul>
          )}
          {writing ? (
            <>
              <span className="muted diff-note-place">
                {t('notes.lines', { file: nameOf(writing.file), n: writing.n })}
              </span>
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
              {d && !d.binary && !refused && (!picked || picked === 'across') && (
                <span className="muted">{t(picked ? 'notes.across' : 'notes.hint')}</span>
              )}
              {d && !d.binary && (
                <Button disabled={!picked || picked === 'across'} onClick={write}>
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
const NONE: Note[] = [];

const nameOf = (file: string) => file.slice(file.lastIndexOf('/') + 1);
const folderOf = (file: string) => file.slice(0, Math.max(0, file.lastIndexOf('/')));

// A path too long for its place gives up its folders before the file's own name
function FilePath({ file }: { file: string }) {
  const name = nameOf(file);
  return (
    <code className="file-path" title={file}>
      <span className="file-folder">{file.slice(0, file.length - name.length)}</span>
      <span className="file-name">{name}</span>
    </code>
  );
}

const sizeText = ({ added, removed }: Pick<Count, 'added' | 'removed'>) =>
  [added && `+${added}`, removed && `−${removed}`].filter(Boolean).join(' ');

function Size({ added, removed }: { added: number; removed: number }) {
  return (
    <>
      {added > 0 && <span className="size-added">+{added}</span>}{' '}
      {removed > 0 && <span className="size-removed">−{removed}</span>}
    </>
  );
}

function FileRow({
  file,
  count,
  notes,
  current,
  onOpen,
}: {
  file: string;
  count: Count | undefined;
  notes: number;
  current: boolean;
  onOpen: () => void;
}) {
  return (
    <li>
      <Button
        variant="row"
        className="file-row"
        title={file}
        aria-current={current}
        // One stop for the Tab key; the arrows go through the rest
        tabIndex={current ? 0 : -1}
        onClick={onOpen}
      >
        <span className="file-name">{nameOf(file)}</span>
        <span className="file-marks">
          {notes > 0 && <Badge tone="wait">{t('notes.count', { n: notes })}</Badge>}
          {count && <Badge tone={STATUS[count.status].tone}>{t(STATUS[count.status].label)}</Badge>}
        </span>
        <span className="file-folder">{folderOf(file)}</span>
        <span className="file-size">{count && !count.binary && <Size {...count} />}</span>
      </Button>
    </li>
  );
}

const CHUNK = 100;

// Drawn again only for another diff or other marks, not for each letter of a note or step of a drag; in chunks, so the
// browser lays out only those near the window
const DiffLines = memo(function DiffLines({ lines, marked }: { lines: DiffLine[]; marked: Lines[] }) {
  const numbers = useMemo(() => lineNumbers(lines), [lines]);
  const widest = numbers.reduce((most, n) => Math.max(most, n.before ?? 0, n.after ?? 0), 0);
  const drawn = lines.map((l, n) => {
    if (l.kind === 'hunk') {
      // Git's own mark of where the lines are; the numbers say that, so only what they are inside of is kept
      const inside = l.text.replace(/^@@.*?@@ ?/, '');
      return n === 0 && !inside ? null : (
        <div key={n} className="diff-line" data-kind="hunk" data-n={n}>
          ⋯ {inside}
        </div>
      );
    }
    return (
      <div
        key={n}
        className="diff-line"
        data-kind={l.kind}
        data-n={n}
        data-before={numbers[n].before ?? ''}
        data-after={numbers[n].after ?? ''}
        data-noted={marked.some((m) => n >= m.from && n <= m.to) || undefined}
      >
        {/* An empty line still takes its height, and its place in a selection */}
        {l.text || '\n'}
      </div>
    );
  });
  const chunks = Array.from({ length: Math.ceil(lines.length / CHUNK) }, (_, n) => n * CHUNK);
  return (
    <div className="diff-lines" style={{ '--digits': `${`${widest}`.length}ch` } as React.CSSProperties}>
      {chunks.map((from) => (
        <div
          key={from}
          className="diff-chunk"
          style={{ containIntrinsicSize: `auto ${Math.min(CHUNK, lines.length - from)}lh` }}
        >
          {drawn.slice(from, from + CHUNK)}
        </div>
      ))}
    </div>
  );
});
