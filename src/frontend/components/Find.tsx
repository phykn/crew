import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '../ui/Button';
import { Input } from '../ui/Field';
import { t } from '../lang';
import { CloseIcon, DownIcon, UpIcon } from './Icons';

// Words are looked for inside one of these, never across two
const BLOCKS = 'p, li, h4, th, td, pre, .bubble, .answer-prompt';

// Every place the words stand in the messages, oldest first, whatever their case and though bold or code splits them
function look(list: HTMLElement, query: string) {
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu');
  const blocks = new Map<Element, Text[]>();
  const walker = document.createTreeWalker(list, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const block = node.parentElement!.closest(BLOCKS);
    if (block && !node.parentElement!.closest('.report-files')) blocks.set(block, [...(blocks.get(block) ?? []), node]);
  }
  const found: Range[] = [];
  for (const nodes of blocks.values()) {
    for (const m of nodes
      .map((n) => n.data)
      .join('')
      .matchAll(pattern)) {
      const range = new Range();
      const end = m.index + m[0].length;
      let from = 0;
      for (const node of nodes) {
        const to = from + node.length;
        if (m.index >= from && m.index < to) range.setStart(node, m.index - from);
        if (end > from && end <= to) range.setEnd(node, end - from);
        from = to;
      }
      found.push(range);
    }
  }
  return found;
}

// A small field over the conversation that marks its words there; it starts at the newest and steps back through older ones
export function Find({
  list,
  asked,
  words,
  onMove,
  onClose,
}: {
  list: RefObject<HTMLElement | null>;
  // Asked for again while open, the field takes the keyboard back
  asked: number;
  // What is searched; a change to it looks again
  words: unknown;
  onMove: () => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<Range[]>([]);
  // Which of them the user is at, from the oldest, so words that come in meanwhile do not move it
  const [at, setAt] = useState(0);
  const bar = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const text = query.trim();
  const now = found[at];
  // The words and the match last gone to, so only the user's own step scrolls the conversation
  const looked = useRef('');
  const gone = useRef('');

  // The keyboard goes back to where it was, unless the user has taken it elsewhere meanwhile
  useLayoutEffect(() => {
    const from = document.activeElement;
    const held = bar.current!;
    return () => {
      if (!held.contains(document.activeElement)) return;
      const back = from && from !== document.body ? from : document.getElementById('composer-text');
      (back as HTMLElement | null)?.focus();
    };
  }, []);
  useLayoutEffect(() => field.current?.select(), [asked]);

  useLayoutEffect(() => {
    const same = looked.current === text;
    const next = text ? look(list.current!, text) : [];
    setFound(next);
    // New words start at the newest place they stand
    setAt((n) => (same ? Math.min(n, next.length - 1) : next.length - 1));
    looked.current = text;
  }, [text, words, list]);
  useEffect(() => {
    CSS.highlights.set('found', new Highlight(...found));
    return () => void CSS.highlights.delete('found');
  }, [found]);
  useEffect(() => {
    if (!now) return;
    const mark = new Highlight(now);
    mark.priority = 1;
    CSS.highlights.set('found-now', mark);
    if (gone.current !== `${text} ${at}`) {
      gone.current = `${text} ${at}`;
      const box = list.current!;
      const mine = now.getBoundingClientRect();
      const seen = box.getBoundingClientRect();
      onMove();
      // Already in sight, it stays where it is, clear of the field at the top
      if (mine.top < seen.top + seen.height / 5 || mine.bottom > seen.bottom)
        box.scrollTop += (mine.top + mine.bottom) / 2 - (seen.top + seen.bottom) / 2;
    }
    return () => void CSS.highlights.delete('found-now');
  }, [now]);

  const step = (by: number) => found.length && setAt((at + by + found.length) % found.length);
  return (
    <div
      ref={bar}
      className="find"
      role="search"
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === 'Escape') onClose();
        if (e.key === 'Enter' && e.target === field.current) step(e.shiftKey ? 1 : -1);
      }}
    >
      <Input
        ref={field}
        size="md"
        className="find-field"
        value={query}
        placeholder={t('find.label')}
        aria-label={t('find.label')}
        onChange={(e) => setQuery(e.target.value)}
      />
      <span className="find-count" role="status">
        {text && (found.length ? `${at + 1}/${found.length}` : t('find.none'))}
      </span>
      <Button
        variant="quiet"
        size="md"
        iconOnly
        disabled={!found.length}
        aria-label={t('find.older')}
        title={`${t('find.older')} (Enter)`}
        onClick={() => step(-1)}
      >
        <UpIcon />
      </Button>
      <Button
        variant="quiet"
        size="md"
        iconOnly
        disabled={!found.length}
        aria-label={t('find.newer')}
        title={`${t('find.newer')} (Shift+Enter)`}
        onClick={() => step(1)}
      >
        <DownIcon />
      </Button>
      <Button
        variant="quiet"
        size="md"
        iconOnly
        aria-label={t('action.close')}
        title={`${t('action.close')} (Esc)`}
        onClick={onClose}
      >
        <CloseIcon />
      </Button>
    </div>
  );
}
