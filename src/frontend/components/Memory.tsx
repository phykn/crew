import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CrewMember } from '../../backend/domain/crew';
import type { Change, Doc, Memory as Note } from '../../backend/domain/wiki';
import { stamp, when } from '../time';
import { roleName } from '../locale';
import { call, follow } from '../api';
import { Button } from '../ui/Button';
import { Choice } from '../ui/Choice';
import { Empty } from '../ui/Empty';
import { Input } from '../ui/Field';
import { Segmented } from '../ui/Segmented';
import { Toolbar, ToolbarEnd } from '../ui/Toolbar';
import { CloseIcon, MemberDot, PencilIcon } from './Icons';
import { Markdown } from './Markdown';
import { type Graph, WikiGraph } from './WikiGraph';
import { type Key, t } from '../lang';

const KIND: Record<Change['kind'], Key> = { create: 'diff.created', edit: 'diff.changed', delete: 'diff.deleted' };
const ALL = 'all';
// The document last read in each project, for as long as the app is open
const lastRead = new Map<number, string>();

export type MemoryView = 'wiki' | 'agents';
type Known = { docs: Doc[]; changes: Change[]; links: Graph; notes: Note[] };

// The memory tab: the project wiki everyone shares, and each member's own notes
export function Memory({
  projectId,
  members,
  active,
  view,
  onView,
  memberId,
  onMember,
}: {
  projectId: number;
  members: CrewMember[];
  // Kept mounted under another tab, where it keeps the reader's place and reads nothing
  active: boolean;
  view: MemoryView;
  onView: (view: MemoryView) => void;
  memberId: number | null;
  onMember: (id: number | null) => void;
}) {
  const [known, setKnown] = useState<Known | null>(null);
  const [graph, setGraph] = useState(false);
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState(() => lastRead.get(projectId) ?? null);
  // Whether a document is open beside the graph
  const [beside, setBeside] = useState(false);
  // How often the window came back; the user may have put a file right in their editor meanwhile
  const [back, setBack] = useState(0);

  useEffect(() => {
    if (!active) return;
    const onFocus = () => setBack((n) => n + 1);
    addEventListener('focus', onFocus);
    return () => removeEventListener('focus', onFocus);
  }, [active]);
  useEffect(() => {
    if (!active) return;
    return follow(
      () =>
        Promise.all([
          call('wiki.list', { projectId }),
          call('wiki.timeline', { projectId }),
          call('wiki.graph', { projectId }),
          call('memories.list', { projectId }),
        ]),
      ([docs, changes, links, notes]) =>
        // A part that reads the same stays the same, so the graph is not laid out again for nothing
        setKnown((old) => ({
          docs: kept(old?.docs, docs),
          changes: kept(old?.changes, changes),
          links: kept(old?.links, links),
          notes: kept(old?.notes, notes),
        })),
      (t) => t === 'wiki',
    );
  }, [projectId, active, back]);

  const docs = known?.docs ?? [];
  const has = (title: string) => docs.some((d) => d.title === title);
  // With nothing picked, or the picked one gone, what the crew wrote last shows
  const title =
    picked !== null && (has(picked) || (graph && beside))
      ? picked
      : (known?.changes.find((c) => has(c.title))?.title ?? docs[0]?.title ?? null);
  // Held on to, so a change elsewhere in the wiki never turns the page under the reader
  useEffect(() => {
    if (title === null || !has(title)) return;
    lastRead.set(projectId, title);
    setPicked(title);
  }, [title]);

  const found = query.trim() ? find(docs, query) : null;
  function openTitle(to: string) {
    setPicked(to);
    setBeside(true);
  }

  // A file gone since it was read opens nothing, so what is there is read again
  const edit = (opening: Promise<void>) => void opening.catch(() => setBack((n) => n + 1));

  // Nothing is said to be missing before it has been read
  if (!known) return <div className="memory" />;
  return (
    <div className="memory">
      <Toolbar title={t('tab.memory')}>
        <Segmented
          label={t('memory.kind')}
          value={view}
          options={[
            { value: 'wiki', label: t('memory.wiki') },
            { value: 'agents', label: t('memory.agents') },
          ]}
          onChange={onView}
        />
        {view === 'wiki' && docs.length > 0 && (
          <>
            <Input
              size="md"
              className="wiki-find"
              value={query}
              placeholder={t('memory.find')}
              aria-label={t('memory.find')}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === 'Enter' && found?.length) openTitle(found[0].title);
                if (e.key === 'Escape') setQuery('');
              }}
            />
            <ToolbarEnd>
              <Button
                pressed={graph}
                onClick={() => {
                  setGraph(!graph);
                  setBeside(false);
                }}
              >
                {t('memory.graph')}
              </Button>
            </ToolbarEnd>
          </>
        )}
        {view === 'agents' && (
          <ToolbarEnd>
            <Choice
              label={t('memory.member')}
              value={memberId ? String(memberId) : ALL}
              options={[
                { value: ALL, label: t('memory.allMembers') },
                ...members.map((m) => ({ value: String(m.id), label: `${m.role} ${m.nickname}` })),
              ]}
              onChange={(v) => onMember(v === ALL ? null : Number(v))}
            />
          </ToolbarEnd>
        )}
      </Toolbar>
      {/* Both stay drawn, the one out of sight hidden, so a look at the other loses no place */}
      <div className="memory-view" hidden={view !== 'wiki'}>
        {docs.length ? (
          <Wiki
            known={known}
            found={found}
            graph={graph}
            title={title!}
            beside={beside}
            onOpen={openTitle}
            onClose={() => setBeside(false)}
            onEdit={(title) => edit(call('wiki.open', { projectId, title }))}
          />
        ) : (
          <Empty>{t('memory.noDocs')}</Empty>
        )}
      </div>
      <div className="memory-view" hidden={view !== 'agents'}>
        <Notes
          notes={known.notes}
          members={members}
          memberId={memberId}
          onEdit={(memberId) => edit(call('memories.open', { projectId, memberId }))}
        />
      </div>
    </div>
  );
}

function Wiki({
  known: { docs, changes, links },
  found,
  graph,
  title,
  beside,
  onOpen,
  onClose,
  onEdit,
}: {
  known: Known;
  found: Found[] | null;
  graph: boolean;
  title: string;
  beside: boolean;
  onOpen: (title: string) => void;
  onClose: () => void;
  // Opens its file in the user's own editor
  onEdit: (title: string) => void;
}) {
  // Laid out only once asked for, and kept from then on with the zoom the user left it at
  const [drawn, setDrawn] = useState(graph);
  if (graph && !drawn) setDrawn(true);
  const page = useRef<HTMLDivElement>(null);
  const toc = useRef<HTMLUListElement>(null);
  const has = (title: string) => docs.some((d) => d.title === title);
  const doc = docs.find((d) => d.title === title);
  const last = new Map([...changes].reverse().map((c) => [c.title, c]));
  const change = last.get(title);
  const from = links.edges.filter((e) => e.to === title).map((e) => e.from);

  // Another document starts at its top, and its line in the list is in sight, also on coming back from the graph
  useLayoutEffect(() => {
    page.current?.scrollTo(0, 0);
  }, [title]);
  useLayoutEffect(() => {
    toc.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' });
  }, [title, graph]);

  return (
    <div className="wiki" data-graph={graph || undefined}>
      <div className="wiki-top">
        <ul ref={toc} className="wiki-toc" aria-label={t('memory.toc')} hidden={graph}>
          {(found ?? docs.map((d) => ({ ...d, line: null }))).map((d) => (
            <li key={d.title}>
              <Button variant="row" aria-current={d.title === title || undefined} onClick={() => onOpen(d.title)}>
                <span className="wiki-item">
                  {d.title}
                  {d.line ? (
                    <span className="wiki-item-line">{d.line}</span>
                  ) : (
                    last.has(d.title) && <time title={stamp(last.get(d.title)!.at)}>{when(last.get(d.title)!.at)}</time>
                  )}
                </span>
              </Button>
            </li>
          ))}
          {found && !found.length && <li className="muted">{t('memory.notFound')}</li>}
        </ul>
        {drawn && (
          <div className="wiki-map" hidden={!graph}>
            <WikiGraph
              graph={links}
              found={found && found.map((d) => d.title)}
              open={beside ? title : null}
              onOpen={onOpen}
              onClose={onClose}
            />
          </div>
        )}
        <div ref={page} className="wiki-doc" aria-label={t('memory.doc')} hidden={graph && !beside}>
          <header className="wiki-doc-head">
            <h3>{title}</h3>
            {doc && (
              <Button size="sm" title={t('memory.openHint')} onClick={() => onEdit(title)}>
                <PencilIcon />
                {t('memory.open')}
              </Button>
            )}
            {graph && (
              <Button variant="quiet" iconOnly aria-label={t('action.close')} onClick={onClose}>
                <CloseIcon />
              </Button>
            )}
          </header>
          {doc && change && (
            <p className="wiki-doc-meta">
              <Source change={change} />
            </p>
          )}
          {doc ? (
            <Markdown className="wiki-body" text={doc.body} docs={{ has, open: onOpen }} />
          ) : (
            <p className="wiki-body muted">{t('memory.unwrittenText')}</p>
          )}
          {from.length > 0 && (
            <p className="wiki-backlinks" aria-label={t('memory.backlinks')}>
              <span className="muted">{t('memory.linkedFrom')}</span>
              {from.map((one) => (
                <Button key={one} variant="link" onClick={() => onOpen(one)}>
                  {one}
                </Button>
              ))}
            </p>
          )}
        </div>
      </div>
      {changes.length > 0 && (
        <ol className="wiki-timeline" aria-label={t('memory.timeline')} hidden={graph}>
          {changes.map((c, i) => (
            <li key={changes.length - i} className="wiki-change">
              <time>{stamp(c.at)}</time>
              <span className="wiki-kind" data-kind={c.kind}>
                {t(KIND[c.kind])}
              </span>
              <span className="log-text">
                {has(c.title) ? (
                  <Button variant="link" onClick={() => onOpen(c.title)}>
                    {c.title}
                  </Button>
                ) : (
                  c.title
                )}{' '}
                <span className="muted">
                  <Source change={c} timed={false} />
                </span>
              </span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

// Who changed a document, in which task, and when
function Source({ change: c, timed = true }: { change: Change; timed?: boolean }) {
  return [
    c.author === 'user' ? t('memory.user') : roleName(c.author),
    c.taskId && t('memory.task', { id: c.taskId }),
    timed && stamp(c.at),
  ]
    .filter(Boolean)
    .join(' · ');
}

function Notes({
  notes,
  members,
  memberId,
  onEdit,
}: {
  notes: Note[];
  members: CrewMember[];
  memberId: number | null;
  onEdit: (memberId: number) => void;
}) {
  const one = members.find((m) => m.id === memberId);
  const shown = one ? notes.filter((n) => n.key === one.base) : notes;
  if (!shown.length)
    return (
      <Empty>
        {one && notes.length ? t('memory.noNotesOf', { name: `${one.role} ${one.nickname}` }) : t('memory.noNotes')}
      </Empty>
    );
  return (
    <ul className="notes" aria-label={t('memory.notes')}>
      {shown.map((n) => {
        const member = members.find((m) => m.key === n.key);
        return (
          <li key={n.key} className="note">
            <header className="note-head">
              <MemberDot base={n.key} />
              <h3>{member?.role ?? roleName(n.key)}</h3>
              <span className="muted">{member?.nickname}</span>
              {member && (
                <Button size="sm" title={t('memory.openHint')} onClick={() => onEdit(member.id)}>
                  <PencilIcon />
                  {t('memory.open')}
                </Button>
              )}
            </header>
            <Markdown className="note-body" text={n.text} />
          </li>
        );
      })}
    </ul>
  );
}

function kept<T>(old: T | undefined, now: T): T {
  return old !== undefined && JSON.stringify(old) === JSON.stringify(now) ? old : now;
}

type Found = Doc & { line: string | null };

// Titles that hold the words first, then documents that hold them in their text, each with the line that does
function find(docs: Doc[], query: string): Found[] {
  const words = query.trim().toLowerCase();
  const holds = (text: string) => text.toLowerCase().includes(words);
  const titled = docs.filter((d) => holds(d.title)).map((d) => ({ ...d, line: null }));
  const told = docs.flatMap((d) => {
    const line = holds(d.title) ? undefined : d.body.split('\n').find(holds);
    return line === undefined ? [] : [{ ...d, line: around(line, words) }];
  });
  return [...titled, ...told];
}

// The words with a little of their line, past the marks that lay it out
function around(line: string, words: string) {
  const text = line.replace(/^[\s#>*|-]+/, '').replace(/\[\[|\]\]|[`*|]/g, '');
  const from = text.toLowerCase().indexOf(words) - 12;
  return from > 0 ? `…${text.slice(from)}` : text;
}
