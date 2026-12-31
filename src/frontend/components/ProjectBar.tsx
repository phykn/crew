import * as Select from '@radix-ui/react-select';
import { useRef, useState } from 'react';
import type { ListedProject, ListedSession, Project, Session } from '../../backend/domain/records';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { ChoiceTrigger, ChoiceValue } from '../ui/Choice';
import { SelectItem, SelectMenu } from '../ui/Menu';
import type { Waiting } from '../workspace';
import { FolderIcon, PlusIcon } from './Icons';
import { SessionState, inOrder, sessionLabel } from './SessionState';
import { t } from '../lang';
import { keyOf, withKey } from '../keys';

const OPEN = 'open';
const MANAGE = 'manage';

const Shortcut = () => (
  <kbd className="shortcut" aria-hidden="true">
    {keyOf('openFolder')}
  </kbd>
);

// After a pick the message box takes the focus, and the picker must not take it back; words typed there would pick again
function usePick() {
  const picked = useRef(false);
  return {
    opening: () => void (picked.current = false),
    closing: (e: Event) => picked.current && e.preventDefault(),
    pick: (go: () => void) => {
      picked.current = true;
      go();
    },
  };
}

// The project all the rest of the window is about
export function ProjectPicker({
  projects,
  project,
  waiting,
  onProject,
  onOpenFolder,
  onOpenList,
  onManage,
}: {
  projects: ListedProject[];
  project: Project | null;
  waiting: Waiting[];
  onProject: (p: Project) => void;
  onOpenFolder: () => void;
  onOpenList: () => void;
  onManage: () => void;
}) {
  const { opening, closing, pick } = usePick();
  const managing = useRef(false);
  const waits = (id: number) => waiting.some((w) => w.project.id === id);
  const elsewhere = waiting.some((w) => w.project.id !== project?.id);
  return (
    <Select.Root
      value={project ? String(project.id) : ''}
      onOpenChange={(o) => {
        if (!o) return;
        opening();
        onOpenList();
      }}
      onValueChange={(v) => {
        if (v === MANAGE) return void (managing.current = true);
        pick(() => (v === OPEN ? onOpenFolder() : onProject(projects.find((p) => String(p.id) === v)!)));
      }}
    >
      <ChoiceTrigger
        label={elsewhere ? t('tab.waiting', { name: t('project.label') }) : t('project.label')}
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
      <SelectMenu
        onClosing={(e) => {
          closing(e);
          // Once the picker has the focus back, so that closing the list of everything returns there
          if (managing.current) setTimeout(onManage);
          managing.current = false;
        }}
      >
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
        <SelectItem value={OPEN} action aside={<Shortcut />}>
          {t('project.openMore')}
        </SelectItem>
        {/* It also clears projects whose folder is gone, so it is there with none open */}
        <SelectItem value={MANAGE} action>
          {t('tree.title')}
        </SelectItem>
      </SelectMenu>
    </Select.Root>
  );
}

// Which of the conversations with 리드 is open, over the conversation itself, and a fresh one
export function SessionBar({
  sessions,
  session,
  listing,
  onListing,
  onSession,
  onNew,
}: {
  sessions: ListedSession[];
  session: Session;
  // The list, which a key opens too
  listing: boolean;
  onListing: (open: boolean) => void;
  onSession: (s: Session) => void;
  onNew: () => void;
}) {
  const { opening, closing, pick } = usePick();
  const [order, setOrder] = useState<number[]>([]);
  const [shown, setShown] = useState(false);
  if (listing !== shown) {
    setShown(listing);
    if (listing) setOrder(sessions.map((s) => s.id));
  }
  return (
    <div className="session-bar">
      <Select.Root
        value={String(session.id)}
        open={listing}
        onOpenChange={(o) => {
          if (o) opening();
          onListing(o);
        }}
        onValueChange={(v) => pick(() => onSession(sessions.find((s) => String(s.id) === v)!))}
      >
        <ChoiceTrigger
          label={t('session.label')}
          size="md"
          className="session-picker"
          title={withKey(sessionLabel(session), 'sessions')}
        >
          <ChoiceValue>
            <b>{sessionLabel(session)}</b>
          </ChoiceValue>
        </ChoiceTrigger>
        <SelectMenu onClosing={closing}>
          {inOrder(sessions, (s) => s.id, order).map((s) => (
            <SelectItem key={s.id} value={String(s.id)} title={sessionLabel(s)} aside={<SessionState session={s} />}>
              <span className="session-name">{sessionLabel(s)}</span>
            </SelectItem>
          ))}
        </SelectMenu>
      </Select.Root>
      <Button className="session-new" title={withKey(t('chat.newSession'), 'newSession')} onClick={onNew}>
        <PlusIcon />
        {t('chat.newSession')}
      </Button>
    </div>
  );
}
