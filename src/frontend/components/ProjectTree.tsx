import { useEffect, useRef, useState } from 'react';
import type { ListedSession, Project } from '../../backend/domain/records';
import { call, follow } from '../api';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { Confirm } from '../ui/Confirm';
import { Dialog, DialogClose, DialogHead, DialogTitle } from '../ui/Dialog';
import { Empty } from '../ui/Empty';
import { Input } from '../ui/Field';
import { Chevron, FolderIcon, PencilIcon, TrashIcon } from './Icons';
import { SessionState, inOrder, sessionLabel } from './SessionState';
import { t } from '../lang';

type Tree = Awaited<ReturnType<typeof call<'tree.list'>>>;
type Agents = Tree[number]['sessions'][number]['agents'];
type Target = { kind: 'session'; id: number; name: string } | { kind: 'project'; id: number; name: string };
type Impact = { sessions: number; tasks: number; events: number; messages: number };

// Project → session → agent session, with removal that says what it takes before it happens
export function ProjectTree({
  open,
  current,
  onOpen,
  onClose,
  onDeleted,
}: {
  open: boolean;
  // The session the window shows
  current: number | null;
  onOpen: (project: Project, sessionId: number) => void;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const [tree, setTree] = useState<Tree | null>(null);
  const [target, setTarget] = useState<Target | null>(null);
  const [impact, setImpact] = useState<Impact | null>(null);

  const [filter, setFilter] = useState('');
  // The session whose name is being changed
  const [naming, setNaming] = useState<number | null>(null);

  useEffect(() => {
    if (!open) return;
    setFilter('');
    setNaming(null);
    let order: number[] | null = null;
    return follow(
      () => call('tree.list'),
      (next) => {
        const opened = (order ??= next.flatMap((p) => p.sessions.map((s) => s.session.id)));
        setTree(next.map((p) => ({ ...p, sessions: inOrder(p.sessions, (s) => s.session.id, opened) })));
      },
      (topic) => ['projects', 'sessions', 'messages', 'tasks'].includes(topic),
    );
  }, [open]);

  const words = filter.trim().toLowerCase();
  // A project whose own name fits keeps all its sessions
  const found = tree?.flatMap((p) => {
    if (!words || p.project.name.toLowerCase().includes(words)) return [p];
    const sessions = p.sessions.filter((s) => sessionLabel(s.session).toLowerCase().includes(words));
    return sessions.length ? [{ ...p, sessions }] : [];
  });

  // The counts asked for last; a reply for an earlier target, or counts kept from one, never show under another
  const asked = useRef<Target | null>(null);
  async function ask(t: Target) {
    asked.current = t;
    setTarget(t);
    setImpact(null);
    const counts =
      t.kind === 'session'
        ? await call('sessions.impact', { sessionId: t.id })
        : await call('projects.impact', { projectId: t.id });
    if (asked.current === t) setImpact(counts);
  }

  async function confirm() {
    if (!target) return;
    if (target.kind === 'session') await call('sessions.delete', { sessionId: target.id });
    else await call('projects.remove', { projectId: target.id });
    setTarget(null);
    onDeleted();
  }

  return (
    // Escape while a name is being changed leaves only that
    <Dialog open={open} onClose={() => (naming === null ? onClose() : setNaming(null))} className="tree-dialog">
      <DialogHead>
        <DialogTitle>{t('tree.title')}</DialogTitle>
        <Input
          type="search"
          size="md"
          className="tree-filter"
          aria-label={t('tree.filter')}
          placeholder={t('tree.filter')}
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        <DialogClose />
      </DialogHead>
      {found?.length === 0 && <Empty>{t(tree!.length ? 'tree.none' : 'tree.empty')}</Empty>}
      <ul className="tree" aria-label={t('tree.list')}>
        {found?.map(({ project, sessions }) => (
          <li key={project.id} className="tree-project" data-missing={project.missing || undefined}>
            <div className="tree-project-head">
              <FolderIcon />
              <div className="tree-title">
                <span className="tree-name">{project.name}</span>
                <span className="tree-path" title={project.path}>
                  {/* The mark keeps the path reading left to right inside the right-to-left box that cuts its start */}
                  {'\u200e' + project.path}
                </span>
              </div>
              {project.missing && <Badge tone="bad">{t('project.missing')}</Badge>}
              <Button
                variant="quiet"
                tone="danger"
                iconOnly
                onClick={() => ask({ kind: 'project', id: project.id, name: project.name })}
                aria-label={t('tree.delete', { name: project.name })}
                title={t('tree.delete', { name: project.name })}
              >
                <TrashIcon />
              </Button>
            </div>
            {sessions.length > 0 && (
              <ul className="tree-sessions">
                {sessions.map(({ session, agents }) => (
                  <SessionRow
                    key={session.id}
                    session={session}
                    agents={agents}
                    current={session.id === current}
                    missing={project.missing}
                    naming={naming === session.id}
                    onNaming={(on) => setNaming(on ? session.id : null)}
                    onOpen={() => onOpen(project, session.id)}
                    onDelete={() => ask({ kind: 'session', id: session.id, name: sessionLabel(session) })}
                  />
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
      {target && impact && (
        <Confirm
          label={t('tree.confirm')}
          text={
            <>
              {t('tree.deletes', { name: target.name })}{' '}
              {target.kind === 'project' && t('tree.sessions', { n: impact.sessions })}
              {t('tree.records', impact)}
              {target.kind === 'project' && t('tree.filesStay')}
            </>
          }
          actions={[{ label: t('action.delete'), danger: true, run: confirm }]}
          onCancel={() => setTarget(null)}
        />
      )}
    </Dialog>
  );
}

// One line to a session: its name, what it is at, and what can be done with it; who worked in it is folded under
function SessionRow({
  session,
  agents,
  current,
  missing,
  naming,
  onNaming,
  onOpen,
  onDelete,
}: {
  session: ListedSession;
  agents: Agents;
  current: boolean;
  missing: boolean;
  naming: boolean;
  onNaming: (on: boolean) => void;
  onOpen: () => void;
  onDelete: () => void;
}) {
  const [unfolded, setUnfolded] = useState(false);
  const name = sessionLabel(session);
  const pencil = useRef<HTMLButtonElement>(null);
  // The box the name was typed in is gone with the focus, unless the user left it for something else
  const named = useRef(false);
  useEffect(() => {
    if (named.current && !naming && document.activeElement === document.body) pencil.current?.focus();
    named.current = naming;
  }, [naming]);
  return (
    <li className="tree-session">
      <div className="tree-session-head">
        {naming ? (
          <Name session={session} onDone={() => onNaming(false)} />
        ) : (
          <Button
            variant="row"
            size="md"
            className="tree-session-open"
            disabled={missing}
            aria-current={current || undefined}
            aria-label={name}
            title={name}
            onClick={onOpen}
          >
            <span className="tree-session-name">{name}</span>
            <SessionState session={session} />
          </Button>
        )}
        <span className="tree-session-tools">
          {agents.length > 0 && (
            <Button
              variant="quiet"
              iconOnly
              className="tree-unfold"
              aria-expanded={unfolded}
              aria-label={t('tree.members', { name })}
              title={t('tree.members', { name })}
              onClick={() => setUnfolded(!unfolded)}
            >
              <Chevron />
            </Button>
          )}
          <Button
            ref={pencil}
            variant="quiet"
            iconOnly
            disabled={naming}
            aria-label={t('tree.rename', { name })}
            title={t('tree.rename', { name })}
            onClick={() => onNaming(true)}
          >
            <PencilIcon />
          </Button>
          <Button
            variant="quiet"
            tone="danger"
            iconOnly
            onClick={onDelete}
            aria-label={t('tree.delete', { name })}
            title={t('tree.delete', { name })}
          >
            <TrashIcon />
          </Button>
        </span>
      </div>
      {unfolded && (
        <ul className="tree-agents">
          {agents.map((a) => (
            <li key={a.id} className="tree-agent">
              <b>{a.role}</b>
              <span className="muted">{a.nickname}</span>
              <Badge>{t('tree.runs', { n: a.runs })}</Badge>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

// The name in a box of its own: Enter or leaving it keeps what was typed, Escape does not
function Name({ session, onDone }: { session: ListedSession; onDone: () => void }) {
  const [name, setName] = useState(session.title ?? '');
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => box.current!.select(), []);
  const done = useRef(false);
  const keep = () => {
    if (done.current) return;
    done.current = true;
    const title = name.trim();
    if (title && title !== session.title) void call('sessions.rename', { sessionId: session.id, title });
    onDone();
  };
  return (
    <Input
      ref={box}
      size="md"
      className="tree-session-open"
      aria-label={t('tree.name')}
      placeholder={sessionLabel(session)}
      value={name}
      maxLength={80}
      onChange={(e) => setName(e.target.value)}
      onBlur={keep}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
        // Else the same press would work the button the focus goes back to
        e.preventDefault();
        keep();
      }}
    />
  );
}
