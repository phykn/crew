import { useEffect, useRef, useState } from 'react';
import type { ListedProject, Project, Session } from '../backend/domain/records';
import type { Board } from '../backend/app/talk';
import type { CrewMember } from '../backend/domain/crew';
import type { Mode } from '../shared';
import { call, follow, onChanged } from './api';

// What the window opens on, read before anything is drawn so its first picture is already the conversation
export type First = NonNullable<Awaited<ReturnType<typeof readFirst>>>;
export async function readFirst() {
  const [projects, last] = await Promise.all([call('projects.list'), call('last.read')]);
  // A project whose folder is gone is never opened on its own
  const usable = projects.filter((p) => !p.missing);
  const project = usable.find((p) => p.id === last.projectId) ?? usable[0];
  if (!project) return null;
  const [sessions, members] = await Promise.all([
    readSessions(project.id),
    call('members.list', { projectId: project.id }),
  ]);
  const session = sessions.find((s) => s.id === last.sessionId) ?? sessions[0];
  const [messages, tasks] = await Promise.all([
    call('messages.list', { sessionId: session.id }),
    call('tasks.list', { sessionId: session.id }),
  ]);
  return { projects, project, sessions, session, members, messages, tasks };
}

// A project always has a session to talk in
async function readSessions(projectId: number) {
  const list = await call('sessions.list', { projectId });
  if (list.length) return list;
  await call('sessions.create', { projectId });
  return call('sessions.list', { projectId });
}

export type Waiting = Awaited<ReturnType<typeof call<'questions.waiting'>>>[number];

// Reads a list again as the record changes, and keeps the one it has when nothing in it did
function useList<T>(read: () => Promise<T[]>, start: T[], on: readonly string[], of: unknown) {
  const [list, setList] = useState(start);
  useEffect(
    () =>
      follow(
        read,
        (next) => setList((have) => (JSON.stringify(have) === JSON.stringify(next) ? have : next)),
        (topic) => on.includes(topic),
      ),
    [of],
  );
  return list;
}

// The project's sessions as the lists show them, and every card that waits for the user, in any project
export function useSessions(first: First | null, project: Project | null) {
  const sessions = useList(
    async () => (project ? call('sessions.list', { projectId: project.id }) : []),
    first?.sessions ?? [],
    ['sessions', 'messages', 'tasks'],
    project?.id,
  );
  const waiting = useList(() => call('questions.waiting'), [], ['sessions', 'messages', 'projects'], null);
  // Another project's, for the moment until this one's are read
  return { sessions: sessions.filter((s) => s.projectId === project?.id), waiting };
}

// Every task of the project and the lead's open cards, as the board lists them; null until they are read
export function useBoard(project: Project | null) {
  const [board, setBoard] = useState<(Board & { projectId: number }) | null>(null);
  const id = project?.id;
  useEffect(() => {
    if (id === undefined) return;
    return follow(
      async () => ({ projectId: id, ...(await call('board.read', { projectId: id })) }),
      setBoard,
      (topic) => ['tasks', 'messages', 'runs', 'sessions'].includes(topic),
    );
  }, [id]);
  return board?.projectId === id ? board : null;
}

// The project, session, and crew the window shows, and every way to switch or change them
export function useWorkspace(first: First | null) {
  const [projects, setProjects] = useState<ListedProject[]>(first?.projects ?? []);
  const [project, setProject] = useState<Project | null>(first?.project ?? null);
  const [session, setSession] = useState<Session | null>(first?.session ?? null);
  const [members, setMembers] = useState<CrewMember[]>(first?.members ?? []);
  // The project being shown or switched to; a reply read for any other one arrives too late and is dropped
  const current = useRef<number | null>(first?.project.id ?? null);

  // Whoever changes the record, the window or 리드, the main process says so and the window reads it again
  useEffect(
    () =>
      onChanged(async (t) => {
        if (t !== 'projects') return;
        const list = await call('projects.list');
        setProjects(list);
        setProject((p) => list.find((x) => x.id === p?.id) ?? p);
      }),
    [],
  );
  useEffect(() => {
    if (!project) return;
    return onChanged(async (t) => {
      if (t === 'members') {
        const list = await call('members.list', { projectId: project.id });
        if (current.current === project.id) setMembers(list);
      }
      if (t === 'sessions') {
        const list = await call('sessions.list', { projectId: project.id });
        if (current.current !== project.id) return;
        // Every message changes when a session was last talked in, and only its name matters to the rest of the window
        setSession((s) => list.find((x) => x.id === s?.id && x.title !== s.title) ?? s);
      }
    });
  }, [project?.id]);

  // The session may have been made for this start, so it is remembered as a pick is; with none, the empty start lists the folders
  useEffect(() => {
    if (first) void call('last.write', { projectId: first.project.id, sessionId: first.session.id });
    else void refreshProjects();
  }, []);

  async function selectProject(p: Project, sessionId?: number) {
    current.current = p.id;
    const list = await readSessions(p.id);
    const crew = await call('members.list', { projectId: p.id });
    // Picked again in the meantime, as with two quick clicks: only the last pick shows
    if (current.current !== p.id) return;
    setProject(p);
    setMembers(crew);
    selectSession(list.find((s) => s.id === sessionId) ?? list[0], p);
  }

  function selectSession(s: Session, p = project!) {
    setSession(s);
    void call('last.write', { projectId: p.id, sessionId: s.id });
  }

  // A folder deleted outside the app changes nothing in the record, so the list is read again when shown
  async function refreshProjects() {
    setProjects(await call('projects.list'));
  }

  async function openFolder() {
    const p = await call('projects.open');
    if (p) await selectProject(p);
  }

  // After a removal the window falls back to what is left, or to an empty start
  async function afterDelete() {
    const list = await call('projects.list');
    setProjects(list);
    const still = list.find((p) => p.id === project?.id) ?? list.find((p) => !p.missing);
    if (still) await selectProject(still, session?.id);
    else {
      current.current = null;
      setProject(null);
      setSession(null);
      setMembers([]);
    }
  }

  async function newSession() {
    selectSession(await call('sessions.create', { projectId: project!.id }));
  }

  function setMode(mode: Mode) {
    call('projects.setMode', { projectId: project!.id, mode });
  }

  return {
    projects,
    project,
    session,
    members,
    selectProject,
    selectSession,
    openFolder,
    refreshProjects,
    afterDelete,
    newSession,
    setMode,
  };
}
