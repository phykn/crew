// The Markdown agents write, read into blocks and spans; what it does not know stays as the words it was
export type Item = { text: string; body: Block[] };
export type Block =
  | { kind: 'text'; text: string }
  | { kind: 'heading'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'list'; ordered: boolean; start: number; items: Item[] }
  | { kind: 'table'; head: string[]; rows: string[][] }
  | { kind: 'quote'; body: Block[] }
  | { kind: 'rule' };
export type Span =
  | { kind: 'text' | 'code'; text: string }
  | { kind: 'bold' | 'em'; body: Span[] }
  | { kind: 'link'; text: string; url: string }
  | { kind: 'doc'; title: string };

// Backticks that close on their own line are code within words, not a fence
const FENCE = /^\s*(`{3,}(?!.*`)|~{3,})/;
const HEADING = /^\s{0,3}#{1,6}\s+(\S.*)$/;
const RULE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const QUOTE = /^\s{0,3}>\s?/;
const ITEM = /^(\s*)([-*+]|\d{1,3}[.)])\s+(.*)$/;
const DIVIDER = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
// Text nested deeper than anyone writes by hand is left as words, so no input can recurse without end
const DEEPEST = 8;

const indentOf = (line: string) => line.length - line.trimStart().length;
const isTable = (lines: string[], i: number) =>
  lines[i].includes('|') && !!lines[i + 1]?.includes('|') && DIVIDER.test(lines[i + 1]);

export function parseBlocks(source: string, depth = 0): Block[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  if (depth > DEEPEST) return [{ kind: 'text', text: lines.join('\n') }];
  const blocks: Block[] = [];
  let words: string[] = [];
  const flush = () => {
    if (words.length) blocks.push({ kind: 'text', text: words.join('\n') });
    words = [];
  };

  for (let i = 0; i < lines.length; ) {
    const line = lines[i];
    const fence = line.match(FENCE);
    if (fence) {
      flush();
      const code: string[] = [];
      const indent = indentOf(line);
      // A fence still open, as in an answer that is streaming in, runs to the end
      for (i++; i < lines.length && !lines[i].trim().startsWith(fence[1]); i++)
        code.push(lines[i].slice(Math.min(indent, indentOf(lines[i]))));
      i++;
      blocks.push({ kind: 'code', text: code.join('\n') });
    } else if (!line.trim()) {
      flush();
      i++;
    } else if (HEADING.test(line)) {
      flush();
      blocks.push({ kind: 'heading', text: line.match(HEADING)![1].trim() });
      i++;
    } else if (RULE.test(line)) {
      flush();
      blocks.push({ kind: 'rule' });
      i++;
    } else if (QUOTE.test(line)) {
      flush();
      const quoted: string[] = [];
      for (; i < lines.length && QUOTE.test(lines[i]); i++) quoted.push(lines[i].replace(QUOTE, ''));
      blocks.push({ kind: 'quote', body: parseBlocks(quoted.join('\n'), depth + 1) });
    } else if (ITEM.test(line)) {
      flush();
      const list = readList(lines, i, depth);
      blocks.push(list.block);
      i = list.next;
    } else if (isTable(lines, i)) {
      flush();
      const head = cells(line);
      const rows: string[][] = [];
      for (i += 2; i < lines.length && lines[i].includes('|'); i++) {
        const row = cells(lines[i]);
        // Every row has the head's columns, so a short one does not leave the table ragged; a long one keeps its words
        rows.push(head.map((_, n) => (n === head.length - 1 ? row.slice(n).join(' | ') : (row[n] ?? ''))));
      }
      blocks.push({ kind: 'table', head, rows });
    } else {
      words.push(line);
      i++;
    }
  }
  flush();
  return blocks;
}

function pastBlanks(lines: string[], i: number) {
  while (i < lines.length && !lines[i].trim()) i++;
  return i;
}

function readList(lines: string[], from: number, depth: number): { block: Block; next: number } {
  const [, lead, mark] = lines[from].match(ITEM)!;
  const indent = lead.length;
  const ordered = /\d/.test(mark);
  const items: Item[] = [];
  let i = from;
  while (i < lines.length) {
    const item = lines[i].match(ITEM);
    if (!item || item[1].length !== indent || /\d/.test(item[2]) !== ordered || RULE.test(lines[i])) break;
    const body: string[] = [];
    i++;
    // Code opened beside the item's mark is its own up to the closing fence, however it is indented
    const fence = item[3].match(FENCE);
    while (fence && i < lines.length) {
      body.push(lines[i++]);
      if (body.at(-1)!.trim().startsWith(fence[1])) break;
    }
    // What is indented under an item is its own, blank lines between included
    while (i < lines.length) {
      const next = pastBlanks(lines, i);
      if (next === lines.length || indentOf(lines[next]) <= indent) break;
      body.push(...lines.slice(i, next + 1));
      i = next + 1;
    }
    const cut = Math.min(...body.filter((l) => l.trim()).map(indentOf));
    const own = body.map((l) => l.slice(cut));
    if (fence) own.unshift(item[3]);
    items.push({ text: fence ? '' : item[3], body: own.length ? parseBlocks(own.join('\n'), depth + 1) : [] });
    // A blank line between two items of the same list does not end it
    const next = pastBlanks(lines, i);
    if (next > i && lines[next]?.match(ITEM)?.[1].length === indent) i = next;
  }
  return { block: { kind: 'list', ordered, start: ordered ? parseInt(mark) : 1, items }, next: i };
}

function cells(line: string): string[] {
  return line
    .trim()
    .replace(/^\||(?<!\\)\|$/g, '')
    .split(/(?<!\\)\|/)
    .map((c) => c.trim().replace(/\\\|/g, '|'));
}

// Only web addresses open; an address is plain ASCII, so a Korean particle after one is not taken in
const SPAN =
  /`([^`\n]+)`|\*\*((?:`[^`\n]+`|[^*`\n]|\*(?!\*(?!\*)))+)\*\*|\[\[([^\]\n]+)\]\]|\[([^\]\n]{1,300})\]\((https?:\/\/[^\s()]+(?:\([^\s()]*\)[^\s()]*)*)\)|(https?:\/\/[!#-;=?-Z\\^_a-z{}~]+)|\[([^\]\n]{1,300})\]\(([^\s()]+)\)|(?<![\w*])\*(?=[^\s*])([^*\n]*[^\s*])\*(?![\w*])/g;

export function parseSpans(text: string): Span[] {
  const spans: Span[] = [];
  const say = (words: string) => {
    if (words) spans.push({ kind: 'text', text: words });
  };
  let at = 0;
  for (const m of text.matchAll(SPAN)) {
    say(text.slice(at, m.index));
    at = m.index + m[0].length;
    if (m[1]) spans.push({ kind: 'code', text: m[1] });
    else if (m[2]) spans.push({ kind: 'bold', body: parseSpans(m[2]) });
    else if (m[3]) spans.push({ kind: 'doc', title: m[3].trim() });
    else if (m[4]) spans.push({ kind: 'link', text: m[4], url: m[5] });
    else if (m[7]) {
      // A file's address opens nowhere, so it shows as a name, with the words where they say something else
      if (!m[8].endsWith(m[7])) say(`${m[7]} `);
      spans.push({ kind: 'code', text: m[8] });
    } else if (m[9]) spans.push({ kind: 'em', body: parseSpans(m[9]) });
    else {
      // The sentence's own mark after an address is not part of it, nor is a bracket opened before it
      let url = m[6].replace(/[.,;:!?'*]+$/, '');
      if (url.endsWith(')') && !url.includes('(')) url = url.replace(/\)+$/, '');
      spans.push({ kind: 'link', text: url, url });
      at = m.index + url.length;
    }
  }
  say(text.slice(at));
  return spans;
}
