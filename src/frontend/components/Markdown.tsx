import { memo, type ReactNode } from 'react';
import { call } from '../api';
import { type Block, parseBlocks, parseSpans, type Span } from '../markdown';
import { Button } from '../ui/Button';
import { t } from '../lang';

// Where a [[title]] leads: whether it is written yet, and what opens it
type Docs = { has: (title: string) => boolean; open: (title: string) => void };

// What an agent wrote, laid out: headings, lists, tables, code, and links that open in the user's browser
export const Markdown = memo(function Markdown({
  text,
  docs,
  className,
}: {
  text: string;
  docs?: Docs;
  className?: string;
}) {
  return <div className={['md', className].filter(Boolean).join(' ')}>{drawBlocks(parseBlocks(text), docs)}</div>;
});

// One run of words; plain shows an address without opening it, as on a card that asks for a decision
export function Inline({ text, plain }: { text: string; plain?: boolean }) {
  return <>{drawSpans(parseSpans(text), undefined, plain)}</>;
}

function drawBlocks(blocks: Block[], docs?: Docs): ReactNode {
  return blocks.map((b, i) => {
    switch (b.kind) {
      case 'heading':
        return <h4 key={i}>{drawSpans(parseSpans(b.text), docs)}</h4>;
      case 'code':
        return (
          <pre key={i}>
            <code>{b.text}</code>
          </pre>
        );
      case 'rule':
        return <hr key={i} />;
      case 'quote':
        return <blockquote key={i}>{drawBlocks(b.body, docs)}</blockquote>;
      case 'list': {
        const items = b.items.map((item, n) => (
          <li key={n}>
            {drawSpans(parseSpans(item.text), docs)}
            {drawBlocks(item.body, docs)}
          </li>
        ));
        return b.ordered ? (
          <ol key={i} start={b.start}>
            {items}
          </ol>
        ) : (
          <ul key={i}>{items}</ul>
        );
      }
      case 'table':
        return (
          <div key={i} className="md-table">
            <table>
              <thead>
                <tr>
                  {b.head.map((c, n) => (
                    <th key={n}>{drawSpans(parseSpans(c), docs)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {b.rows.map((row, r) => (
                  <tr key={r}>
                    {row.map((c, n) => (
                      <td key={n}>{drawSpans(parseSpans(c), docs)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      default:
        return <p key={i}>{drawSpans(parseSpans(b.text), docs)}</p>;
    }
  });
}

function drawSpans(spans: Span[], docs?: Docs, plain?: boolean): ReactNode {
  return spans.map((s, i) => {
    switch (s.kind) {
      case 'code':
        return <code key={i}>{s.text}</code>;
      case 'bold':
        return <b key={i}>{drawSpans(s.body, docs, plain)}</b>;
      case 'em':
        return <em key={i}>{drawSpans(s.body, docs, plain)}</em>;
      case 'link':
        // The words can say anything, so where it leads always shows: in place, or on pointing at it
        if (plain) return s.text === s.url ? s.url : `${s.text} (${s.url})`;
        return (
          <Button key={i} variant="link" title={s.url} onClick={() => call('link.open', { url: s.url })}>
            {s.text}
          </Button>
        );
      case 'doc':
        if (!docs) return `[[${s.title}]]`;
        // Nothing to open yet, so it is no button
        if (!docs.has(s.title))
          return (
            <span key={i} className="muted" title={t('memory.unwritten')}>
              {s.title}
            </span>
          );
        return (
          <Button key={i} variant="link" onClick={() => docs.open(s.title)}>
            {s.title}
          </Button>
        );
      default:
        return s.text;
    }
  });
}
