import { BrowserWindow, Notification, app, clipboard, dialog, ipcMain, shell } from 'electron';
import path from 'node:path';
import { z } from 'zod';
import { campState } from './camp';
import { questionShown, quitNow } from './leave';
import { setMenu } from './menu';
import { reveal, sendCommand } from './window';
import type { Chat } from '../../app/chat';
import type { Store } from '../sqlite/store';
import { Config } from '../../domain/crew';
import { PROVIDERS } from '../../domain/providers';
import { IMAGE_TYPES, MAX_MESSAGE, MODELS, MODES, MenuWords, Names, View } from '../../../shared';

const id = z.number().int().positive();
// The last line of the log the window has, so only later ones are sent
const Layout = z.record(z.string(), z.object({ x: z.number(), y: z.number() }));
const since = z.number().int().min(0).optional();
const provider = z.enum(PROVIDERS.map((p) => p.id) as [(typeof PROVIDERS)[number]['id']]);
// The window writes as the user; names on record are keys the screen words
const USER = { name: 'user' };

// The run's argument type comes from its schema, so the two cannot drift apart
const handle = <S extends z.ZodType, R>(args: S, run: (a: z.infer<S>) => R) => ({ args, run });

// In the user's own editor; a system that has none for the file shows where it is instead
async function openFile(file: string) {
  if (await shell.openPath(file)) shell.showItemInFolder(file);
}

// The first language the user's system is set to, among the two the window speaks; --lang names another
const systemLang = () =>
  /^ko\b/i.test(app.commandLine.getSwitchValue('lang') || app.getPreferredSystemLanguages()[0] || '') ? 'ko' : 'en';

// Held while they show: one the garbage collector takes no longer hears its click
const notes = new Set<Notification>();

// The window's own state, answered from the record alone, so the window draws before the crew is ready
export function windowHandlers(store: Store, win: () => BrowserWindow | null) {
  const readView = () => View.parse(JSON.parse(store.readSetting('view') ?? '{}'));
  return {
    // The window's language, the system's until the user picks one
    'lang.read': handle(z.undefined(), () => z.enum(['ko', 'en']).catch(systemLang).parse(store.readSetting('lang'))),
    'lang.write': handle(z.enum(['ko', 'en']), (a) => store.writeSetting('lang', a)),
    'view.read': handle(z.undefined(), () => readView()),
    'view.write': handle(View, (a) => store.writeSetting('view', JSON.stringify({ ...readView(), ...a }))),
    'window.words': handle(MenuWords, (a) => setMenu(a, sendCommand)),
    // A report or a card that comes while the user is in another window would otherwise wait unseen
    'window.notify': handle(
      z.object({ sessionId: id, questionId: id.optional(), title: z.string(), body: z.string() }),
      (a) => {
        const w = win();
        if (!w || w.isFocused() || !Notification.isSupported()) return;
        const note = new Notification({
          title: a.title,
          body: a.body.length > 200 ? `${a.body.slice(0, 200)}…` : a.body,
        });
        note.on('close', () => notes.delete(note));
        note.on('click', () => {
          notes.delete(note);
          reveal();
          if (!store.hasSession(a.sessionId)) return;
          const session = store.readSession(a.sessionId);
          const project = store.projectOf(a.sessionId);
          w.webContents.send('navigate', { view: 'chat', project, session, questionId: a.questionId });
        });
        notes.add(note);
        note.show();
      },
    ),
    // The question before a quit: the window has it up, and the user's yes
    'window.asked': handle(z.undefined(), () => questionShown()),
    'window.quit': handle(z.undefined(), () => quitNow()),
  };
}

// Every other call the window can make, with the schema its arguments must pass
export function createHandlers(chat: Chat, win: () => BrowserWindow | null) {
  const { store, crew, members, workflows, wiki, tasks, talk } = chat;
  return {
    'projects.list': handle(z.undefined(), () => store.listProjects()),
    // The window's only door onto the clipboard, so what lands there is a copy the user asked for
    'clipboard.write': handle(z.object({ text: z.string().max(200_000) }), (a) => clipboard.writeText(a.text)),
    // An agent wrote the address, so nothing but a web page opens, and only in the user's own browser
    'link.open': handle(z.object({ url: z.url({ protocol: /^https?$/ }).max(4000) }), (a) => shell.openExternal(a.url)),
    'projects.open': handle(z.undefined(), async () => {
      const w = win();
      const picked = w
        ? await dialog.showOpenDialog(w, { properties: ['openDirectory'] })
        : await dialog.showOpenDialog({ properties: ['openDirectory'] });
      if (picked.canceled || !picked.filePaths[0]) return null;
      return chat.addProject(picked.filePaths[0]);
    }),
    'projects.setMode': handle(z.object({ projectId: id, mode: z.enum(MODES) }), (a) =>
      chat.setMode(a.projectId, a.mode),
    ),
    'projects.impact': handle(z.object({ projectId: id }), (a) => store.impact(a)),
    'projects.remove': handle(z.object({ projectId: id }), (a) => chat.removeProject(a.projectId)),
    // Projects, then their sessions, then each session's agent sessions
    'tree.list': handle(z.undefined(), () =>
      store.listProjects().map((project) => {
        const who = new Map(
          store.listMembers(project.id).map((m) => [m.id, { role: crew.defOf(m).role, nickname: crew.nicknameOf(m) }]),
        );
        return {
          project,
          sessions: store.listSessions(project.id).map((session) => ({
            session,
            agents: store.listAgentTree(session.id).map((a) => ({ ...a, ...who.get(a.memberId)! })),
          })),
        };
      }),
    ),
    'sessions.list': handle(z.object({ projectId: id }), (a) => store.listSessions(a.projectId)),
    'sessions.create': handle(z.object({ projectId: id }), (a) => chat.createSession(a.projectId)),
    'sessions.rename': handle(z.object({ sessionId: id, title: z.string().trim().min(1).max(80) }), (a) =>
      chat.renameSession(a.sessionId, a.title),
    ),
    'sessions.impact': handle(z.object({ sessionId: id }), (a) => store.impact(a)),
    'sessions.delete': handle(z.object({ sessionId: id }), (a) => chat.deleteSession(a.sessionId)),
    'last.read': handle(
      z.undefined(),
      () => JSON.parse(store.readSetting('last') ?? '{}') as { projectId?: number; sessionId?: number },
    ),
    'last.write': handle(z.object({ projectId: id.optional(), sessionId: id.optional() }), (a) =>
      store.writeSetting('last', JSON.stringify(a)),
    ),
    'messages.list': handle(z.object({ sessionId: id }), (a) => store.listMessages(a.sessionId)),
    // A window coming back to a session learns whether the interpreter is still answering there
    'messages.busy': handle(z.object({ sessionId: id }), (a) => !!chat.runs.live(a.sessionId)),
    // Words, pictures up to about 5MB as Claude takes them, or both; the reply comes through the change feed
    'messages.send': handle(
      z
        .object({
          sessionId: id,
          text: z.string().trim().max(MAX_MESSAGE),
          images: z
            .array(z.object({ mediaType: z.enum(IMAGE_TYPES), data: z.string().min(1).max(7_000_000) }))
            .max(5)
            .default([]),
        })
        .refine((a) => a.text || a.images.length),
      (a) => {
        void chat.send(a.sessionId, a.text, a.images);
      },
    ),
    // Asks the last message again, as once the user has logged in, without saying it twice in the chat
    'messages.retry': handle(z.object({ sessionId: id }), (a) => {
      void chat.retry(a.sessionId);
    }),
    // Stops only the interpreter's answer; tasks it started go on and have their own stop
    'messages.stop': handle(z.object({ sessionId: id }), (a) => {
      void chat.runs.live(a.sessionId)?.stop();
    }),
    // The first screen: every task of the project, whichever session it came from
    'board.read': handle(z.object({ projectId: id }), (a) => talk.board(a.projectId)),
    'talk.read': handle(z.object({ taskId: id }), (a) => talk.read(a.taskId)),
    'talk.say': handle(z.object({ taskId: id, text: z.string().trim().min(1).max(MAX_MESSAGE) }), (a) => {
      void talk.say(a.taskId, a.text);
    }),
    'tasks.list': handle(z.object({ sessionId: id }), (a) => store.listTasks(a.sessionId)),
    'tasks.stop': handle(z.object({ id }), (a) => tasks.stop(a.id)),
    'tasks.resume': handle(z.object({ id }), (a) => tasks.resume(a.id)),
    'tasks.dismiss': handle(z.object({ id }), (a) => {
      const sessionId = store.dismissTask(a.id);
      if (sessionId !== null) chat.emit('changed', { topic: 'tasks', sessionId });
    }),
    'tasks.progress': handle(z.object({ sessionId: id }), (a) => tasks.progress(a.sessionId)),
    'tasks.results': handle(z.object({ sessionId: id }), (a) => tasks.results(a.sessionId)),
    'changes.list': handle(z.object({ taskId: id, versionId: id }), (a) => tasks.changed(a.taskId, a.versionId)),
    'changes.file': handle(z.object({ taskId: id, versionId: id, file: z.string().min(1) }), (a) =>
      tasks.change(a.taskId, a.versionId, a.file),
    ),
    'tasks.notes': handle(
      z.object({
        taskId: id,
        versionId: id,
        notes: z
          .array(
            z.object({
              file: z.string().min(1),
              from: z.number().int().min(0),
              to: z.number().int().min(0),
              text: z.string().trim().min(1),
            }),
          )
          .min(1),
      }),
      (a) => tasks.notes(a.taskId, a.versionId, a.notes),
    ),
    'tasks.revert': handle(z.object({ id }), (a) => tasks.revert(a.id)),
    'tasks.putBack': handle(z.object({ id }), (a) => tasks.revert(a.id, true)),
    'wiki.list': handle(z.object({ projectId: id }), (a) => wiki.list(a.projectId)),
    'wiki.timeline': handle(z.object({ projectId: id }), (a) => wiki.timeline(a.projectId)),
    'wiki.graph': handle(z.object({ projectId: id }), (a) => wiki.graph(a.projectId)),
    'memories.list': handle(z.object({ projectId: id, memberId: id.optional() }), (a) =>
      wiki.memories(a.projectId, a.memberId),
    ),
    // Named by title or member, never by path, so nothing outside the project's .crew folder opens
    'wiki.open': handle(z.object({ projectId: id, title: z.string().min(1).max(500) }), (a) =>
      openFile(wiki.docFile(a.projectId, a.title)),
    ),
    'memories.open': handle(z.object({ projectId: id, memberId: id }), (a) =>
      openFile(wiki.notesFile(a.projectId, a.memberId)),
    ),
    'usage.list': handle(z.object({ sessionId: id }), (a) => chat.runs.spend(a.sessionId)),
    'workflows.kinds': handle(z.object({ projectId: id }), (a) => workflows.list(a.projectId)),
    'workflows.read': handle(z.object({ projectId: id, kind: z.string() }), (a) => workflows.read(a.projectId, a.kind)),
    // From the steps on the editor's canvas, or from those a task ran
    'workflows.create': handle(
      z.object({
        projectId: id,
        label: z.string(),
        use: z.string().optional(),
        from: z.union([z.object({ steps: z.unknown() }), z.object({ taskId: id })]),
        layout: Layout.optional(),
      }),
      (a) => workflows.create({ ...a, by: USER }),
    ),
    'workflows.remove': handle(z.object({ projectId: id, kind: z.string() }), (a) =>
      workflows.remove(a.projectId, a.kind),
    ),
    'workflows.save': handle(
      z.object({
        projectId: id,
        kind: z.string(),
        base: z.number().int().min(0),
        rules: z.unknown(),
        layout: Layout.optional(),
        reason: z.string().optional(),
      }),
      (a) => workflows.save({ ...a, by: USER, scope: 'future' }),
    ),
    'camp.state': handle(z.object({ sessionId: id, after: since }), (a) => campState(chat, a.sessionId, a.after)),
    'events.list': handle(z.object({ sessionId: id, after: since }), (a) => store.listEvents(a.sessionId, a.after)),
    'questions.answer': handle(z.object({ id, choice: z.string().min(1) }), (a) =>
      chat.questions.answer(a.id, a.choice),
    ),
    // Every card waiting for the user, in any session of any project
    'questions.waiting': handle(z.undefined(), () =>
      store.listWaiting().map((q) => ({
        id: q.id,
        taskId: store.readQuestion(q.id).taskId,
        session: store.readSession(q.sessionId),
        project: store.projectOf(q.sessionId),
      })),
    ),
    'crew.names': handle(Names, (a) => {
      crew.useNames(a);
      chat.emit('changed', { topic: 'members' });
      chat.emit('changed', { topic: 'workflows' });
    }),
    'members.list': handle(z.object({ projectId: id }), (a) => crew.describe(store.listMembers(a.projectId))),
    'members.update': handle(
      z.object({
        id,
        nickname: z.string().trim().min(1).max(12).optional(),
        model: z.enum(MODELS).optional(),
        openModel: z.string().min(1).max(300).nullable().optional(),
        status: z.enum(['hired', 'unhired']).optional(),
      }),
      ({ id, ...change }) => members.update(id, change),
    ),
    'connections.list': handle(z.undefined(), () => chat.connections.list()),
    'connections.saveKey': handle(z.object({ id: provider, key: z.string().trim().min(1).max(500) }), (a) =>
      chat.connections.saveKey(a.id, a.key),
    ),
    'connections.removeKey': handle(z.object({ id: provider }), (a) => chat.connections.removeKey(a.id)),
    'connections.use': handle(z.object({ id: provider }), (a) => chat.connections.use(a.id)),
    'connections.check': handle(z.object({ id: provider }), (a) => chat.connections.check(a.id)),
    'connections.openCodeModels': handle(z.undefined(), () => chat.connections.openCodeModels()),
    'connections.saveOpenCodePath': handle(
      z.object({
        path: z
          .string()
          .trim()
          .max(1000)
          .refine((file) => !file || path.isAbsolute(file)),
      }),
      (a) => chat.connections.saveOpenCodePath(a.path || null),
    ),
    'connections.useOpenCode': handle(z.object({ model: z.string().min(1) }), ({ model }) =>
      chat.connections.useOpenCode(model),
    ),
    'connections.checkOpenCode': handle(z.object({ model: z.string().min(1) }), ({ model }) =>
      chat.connections.checkOpenCode(model),
    ),
    'members.reset': handle(z.object({ id }), (a) => members.reset(a.id)),
    'members.permissions': handle(z.object({ id }), (a) => {
      const member = store.readMemberById(a.id);
      const kit = { skills: Object.keys(crew.skillTexts), mcp: crew.serverNames, user: crew.userAbout };
      return { settings: members.settings(member), kit, changes: store.listPermissionChanges(a.id) };
    }),
    'members.setPermissions': handle(z.object({ id, config: Config }), (a) => members.setPermissions(a.id, a.config)),
    'members.definition': handle(z.object({ id }), (a) => {
      const def = crew.defOf(store.readMemberById(a.id));
      return { role: def.role, description: def.description, instructions: def.instructions };
    }),
  };
}

type CrewHandlers = ReturnType<typeof createHandlers>;
type WindowHandlers = ReturnType<typeof windowHandlers>;
export type Handlers = WindowHandlers & CrewHandlers;

export function registerHandlers(own: WindowHandlers, crew: Promise<CrewHandlers>) {
  ipcMain.handle('call', async (_event, name: string, args: unknown) => {
    const handler = own[name as keyof WindowHandlers] ?? (await crew)[name as keyof CrewHandlers];
    if (!handler) throw new Error(`unknown call ${name}`);
    // The window is untrusted input: nothing reaches a handler without passing its schema
    return (handler.run as (a: unknown) => unknown)(handler.args.parse(args));
  });
}
