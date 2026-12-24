import * as Select from '@radix-ui/react-select';
import { useRef, useState } from 'react';
import type { ListedProject, ListedSession, Project, Session } from '../../backend/domain/records';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { ChoiceTrigger, ChoiceValue } from '../ui/Choice';
import { SelectItem, SelectMenu, SelectSeparator } from '../ui/Menu';
import type { Waiting } from '../workspace';
import { ExplorerIcon, FolderIcon } from './Icons';
import { SessionState, inOrder, sessionLabel } from './SessionState';
import { t } from '../lang';
import { keyOf, withKey } from '../keys';

const OPEN = 'open';
const NEW = 'new';

type Props = {
  projects: ListedProject[];
  project: Project | null;
  sessions: ListedSession[];
  session: Session | null;
  waiting: Waiting[];
  // The session list, which a key opens too
  listing: boolean;
  onListing: (open: boolean) => void;
  onProject: (p: Project) => void;
  onOpenFolder: () => void;
  onOpenList: () => void;
  onSession: (s: Session) => void;
  onNewSession: () => void;
  onExplorer: () => void;
};

const marked = (name: string, waiting: boolean) => (waiting ? t('tab.waiting', { name }) : name);

export function ProjectBar(props: Props) {
  const { projects, project, sessions, session, waiting } = props;
  const [order, setOrder] = useState<number[]>([]);
  const others = inOrder(
    sessions.filter((s) => s.id !== session?.id),
    (s) => s.id,
    order,
  );
  const [shown, setShown] = useState(false);
  if (props.listing !== shown) {
    setShown(props.listing);
    if (props.listing) setOrder(sessions.map((s) => s.id));
  }
  // After a pick the message box takes the focus, and the picker must not take it back; words typed there would pick another session
  const picked = useRef(false);
  const closing = (e: Event) => picked.current && e.preventDefault();
  const pick = (go: () => void) => {
    picked.current = true;
    go();
  };
  const waits = (id: number) => waiting.some((w) => w.project.id === id);
  const elsewhere = waiting.some((w) => w.project.id !== project?.id);
  const beside = waiting.some((w) => w.project.id === project?.id && w.session.id !== session?.id);
  return (
    <div className="project-bar">
      <Select.Root
        value={project ? String(project.id) : ''}
        onOpenChange={(o) => {
          if (!o) return;
          picked.current = false;
          props.onOpenList();
        }}
        onValueChange={(v) =>
          pick(() => (v === OPEN ? props.onOpenFolder() : props.onProject(projects.find((p) => String(p.id) === v)!)))
        }
      >
        <ChoiceTrigger
          label={marked(t('project.label'), elsewhere)}
          size="lg"
          className="project-picker"
          title={project?.path}
          waiting={elsewhere}
        >
          <FolderIcon />
          {/* The value is the title of what is open */}
          <ChoiceValue>
            <b>{project?.name ?? t('project.open')}</b>
          </ChoiceValue>
        </ChoiceTrigger>
        <SelectMenu onClosing={closing}>
          {/* The open one is already on the button, so the menu lists only where else to go */}
          {projects
            .filter((p) => p.id !== project?.id)
            .map((p) => (
              <SelectItem
                key={p.id}
                value={String(p.id)}
                title={p.path}
                disabled={p.missing}
                aside={
                  p.missing ? (
                    <Badge tone="bad">{t('project.missing')}</Badge>
                  ) : (
                    waits(p.id) && <Badge tone="wait">{t('session.waiting')}</Badge>
                  )
                }
              >
                {p.name}
              </SelectItem>
            ))}
          <SelectItem value={OPEN} action aside={<Shortcut of="openFolder" />}>
            {t('project.openMore')}
          </SelectItem>
        </SelectMenu>
      </Select.Root>
      <Select.Root
        value={session ? String(session.id) : ''}
        disabled={!project}
        open={props.listing}
        onOpenChange={(o) => {
          if (o) picked.current = false;
          props.onListing(o);
        }}
        onValueChange={(v) =>
          pick(() => (v === NEW ? props.onNewSession() : props.onSession(sessions.find((s) => String(s.id) === v)!)))
        }
      >
        <ChoiceTrigger
          label={marked(t('session.label'), beside)}
          size="lg"
          className="session-picker"
          title={withKey(session ? sessionLabel(session) : t('session.label'), 'sessions')}
          waiting={beside}
        >
          <ChoiceValue>
            <b>{session ? sessionLabel(session) : t('session.label')}</b>
          </ChoiceValue>
        </ChoiceTrigger>
        <SelectMenu align="end" onClosing={closing}>
          <SelectItem value={NEW} action aside={<Shortcut of="newSession" />}>
            {t('chat.newSession')}
          </SelectItem>
          {others.length > 0 && <SelectSeparator />}
          {others.map((s) => (
            <SelectItem key={s.id} value={String(s.id)} title={sessionLabel(s)} aside={<SessionState session={s} />}>
              <span className="session-name">{sessionLabel(s)}</span>
            </SelectItem>
          ))}
        </SelectMenu>
      </Select.Root>
      {/* Folders and sessions both, so it sits beside the two pickers rather than in either; it also clears projects whose folder is gone */}
      <Button size="lg" iconOnly aria-label={t('tree.title')} title={t('tree.title')} onClick={props.onExplorer}>
        <ExplorerIcon />
      </Button>
    </div>
  );
}

function Shortcut({ of }: { of: 'openFolder' | 'newSession' }) {
  return (
    <kbd className="shortcut" aria-hidden="true">
      {keyOf(of)}
    </kbd>
  );
}
