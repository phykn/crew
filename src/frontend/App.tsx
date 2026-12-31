import { type ReactNode, useEffect, useState } from 'react';
import type { Project, Session } from '../backend/domain/records';
import { type Leaving, call, onCommand, onNavigate, onQuit } from './api';
import { type First, type Waiting, useBoard, useSessions, useWorkspace } from './workspace';
import { TitleBar } from './components/TitleBar';
import { ProjectPicker, SessionBar } from './components/ProjectBar';
import { Chat } from './components/Chat';
import { Log } from './components/Log';
import { ProjectTree } from './components/ProjectTree';
import { Memory, type MemoryView } from './components/Memory';
import { WorkflowView } from './components/WorkflowView';
import { Board } from './components/Board';
import { TaskWindow } from './components/TaskWindow';
import { CampSide } from './components/CampSide';
import { Elsewhere } from './components/Elsewhere';
import { Split } from './components/Split';
import { TabIcon } from './components/Icons';
import { Changes, type ChangesTarget } from './components/Changes';
import { Connections } from './components/Connections';
import { KeptPanel, Tab, TabList, TabPanel, Tabs } from './ui/Tabs';
import { Confirm } from './ui/Confirm';
import { Button } from './ui/Button';
import { withKey } from './keys';
import { t, useLang } from './lang';
import { type Command, TABS, type Tab as TabName, type View } from '../shared';

const messageBox = () => document.getElementById('task-text') ?? document.getElementById('composer-text');
const asking = () => document.querySelector('[role="dialog"], [role="alertdialog"]');
const isTab = (c: Command): c is TabName => (TABS as readonly string[]).includes(c);

export function App({ first, view }: { first: First | null; view: View }) {
  useLang();
  const ws = useWorkspace(first);
  const { project, session, members } = ws;
  const { sessions, waiting: cards } = useSessions(first, project);
  const board = useBoard(project);
  const [tab, setTab] = useState<TabName>('chat');
  // The task whose own window stands in the conversation's place; null shows the conversation with 리드
  const [taskId, setTaskId] = useState<number | null>(null);
  const task = board?.tasks.find((x) => x.id === taskId);
  const [tree, setTree] = useState(false);
  const [memoryView, setMemoryView] = useState<MemoryView>('wiki');
  // The member whose memory the memory tab shows; null shows everyone's
  const [memoryOf, setMemoryOf] = useState<number | null>(null);
  // The workflow kind the workflow tab shows
  const [kind, setKind] = useState('code');
  // The task the log shows; null shows every task in the session
  const [logTask, setLogTask] = useState<number | null>(null);
  // Which of its rows it shows: one member's, or those in trouble; null shows every row
  const [logOnly, setLogOnly] = useState<string | null>(null);
  // The file whose diff the popup shows; the crew keeps working while it is open
  const [changes, setChanges] = useState<ChangesTarget | null>(null);
  // Unsaved workflow edits belong to this project, so leaving it asks first
  const [workflowDirty, setWorkflowDirty] = useState(false);
  const [leaving, setLeaving] = useState<(() => void) | null>(null);
  const guard = (go: () => void) => (workflowDirty ? setLeaving(() => go) : go());
  const [listing, setListing] = useState(false);
  // The card a notification or a click in the camp was about
  const [card, setCard] = useState<{ questionId: number } | null>(null);
  // What the panel shows: the open task counts as a screen of its own, with its row in the list lit instead of 리드's
  const shown = tab === 'chat' && task ? 'task' : tab;
  const [quitting, setQuitting] = useState<Leaving | null>(null);

  // Where the keyboard goes once the screen has changed: a tab a key opened, the message box, or the box unless the user
  // has gone somewhere else meanwhile
  const [focus, setFocus] = useState<{ on: 'tab' | 'box' | 'free' }>({ on: 'free' });
  useEffect(() => {
    if (focus.on === 'tab') return document.querySelector<HTMLElement>('[role="tab"][data-state="active"]')?.focus();
    const at = document.activeElement;
    const free = !asking() && (!at || at === document.body || !!at.closest('.project-picker, .session-bar'));
    if (focus.on === 'box' || free) messageBox()?.focus();
  }, [focus]);
  // A session or a project picked: whoever picks one goes on to type in it
  async function talk(pick: Promise<void> | void) {
    await pick;
    setFocus({ on: 'free' });
  }
  function newSession() {
    setTab('chat');
    setTaskId(null);
    void talk(ws.newSession());
  }
  const openFolder = () => guard(() => void talk(ws.openFolder()));
  // The unsaved workflow belongs to the project, so only leaving that asks
  function openSession(p: Project, sessionId: number) {
    const go = () => void talk(ws.selectProject(p, sessionId));
    if (p.id === project?.id) go();
    else guard(go);
  }
  // A card stands in one place: a task's own in its window, and 리드's in the conversation
  function openPlace(place: { project: Project; session: Session }, waits?: Pick<Waiting, 'id' | 'taskId'>) {
    setTree(false);
    setChanges(null);
    setTab('chat');
    setTaskId(waits?.taskId ?? null);
    setCard(waits ? { questionId: waits.id } : null);
    if (place.session.id !== session?.id) openSession(place.project, place.session.id);
  }
  // A task's window opens in the session it came from, so going back from it leads to the conversation about it
  function openTask(id: number) {
    const sessionId = board?.tasks.find((x) => x.id === id)?.sessionId;
    setChanges(null);
    setTab('chat');
    setTaskId(id);
    if (project && sessionId && sessionId !== session?.id) openSession(project, sessionId);
    else setFocus({ on: 'free' });
  }
  function openLead(sessionId?: number, questionId?: number) {
    setTab('chat');
    setTaskId(null);
    setCard(questionId === undefined ? null : { questionId });
    if (project && sessionId && sessionId !== session?.id) openSession(project, sessionId);
    else setFocus({ on: 'free' });
  }
  function run(command: Command) {
    if (asking()) return;
    setListing(command === 'sessions' && !!project);
    if (isTab(command)) setTab(command);
    if (command === 'message' || command === 'sessions') setTab('chat');
    if (command === 'chat' || command === 'sessions') setTaskId(null);
    if (isTab(command) || command === 'message')
      setFocus({ on: command === 'chat' || command === 'message' ? 'box' : 'tab' });
    if (command === 'newSession' && project) newSession();
    if (command === 'openFolder') openFolder();
  }
  useEffect(() => onCommand(run));
  useEffect(
    () =>
      onQuit((ev) => {
        setQuitting(ev);
        void call('window.asked');
      }),
    [],
  );

  // A task filter belongs to its session, a member filter to its project
  useEffect(() => {
    setLogTask(null);
    setLogOnly(null);
  }, [session?.id]);
  useEffect(() => {
    setMemoryOf(null);
    setKind('code');
  }, [project?.id]);

  function openLog(taskId: number | null) {
    setLogTask(taskId);
    setLogOnly(null);
    setTab('log');
  }

  // The first card that waits in this project, or the one named
  const here = cards.filter((c) => c.project.id === project?.id);
  function openCard(questionId?: number) {
    const waits = questionId === undefined ? here[0] : here.find((c) => c.id === questionId);
    if (waits) openPlace(waits, waits);
  }

  // 리드 moves the window the way the user would by clicking, and a notification opens what it was about
  useEffect(() =>
    onNavigate((ev) => {
      if (ev.view === 'chat')
        return openPlace(
          ev,
          cards.find((c) => c.id === ev.questionId),
        );
      if (ev.sessionId !== session?.id) return;
      if (ev.view === 'log') openLog(ev.taskId ?? null);
      else if (ev.view === 'wiki') {
        setMemoryView('wiki');
        setTab('memory');
      } else {
        setKind(ev.kind ?? 'code');
        setTab('workflow');
      }
    }),
  );

  // With nothing open the one thing to do is open a folder, so the first screen says what comes of it, and every other tab
  // about a project just offers it
  const start = (intro?: ReactNode) => (
    <div className="no-project">
      {intro ?? <p>{t('app.noProject')}</p>}
      <Button variant="primary" size="lg" title={withKey(t('project.open'), 'openFolder')} onClick={openFolder}>
        {t('project.open')}
      </Button>
    </div>
  );
  const kept = (value: TabName) => ({ value, className: 'tab-body', open: tab === value });
  const row = (value: TabName, name: string) => (
    <Tab key={value} value={value} icon={<TabIcon tab={value} />} name={name} title={withKey(name, value)} />
  );
  const welcome = (
    <>
      <h2>{t('app.start.title')}</h2>
      <p>{t('app.start.what')}</p>
      <p>
        {t('app.start.needs')}{' '}
        <Button variant="link" onClick={() => setTab('connect')}>
          {t('app.start.connect')}
        </Button>
      </p>
    </>
  );

  return (
    <div className="app">
      <TitleBar>
        {/* The first stop of the Tab key, seen only while it has the focus: the whole crew stands before the message box */}
        {session && (
          <Button className="to-message" title={withKey(t('menu.message'), 'message')} onClick={() => run('message')}>
            {t('menu.message')}
          </Button>
        )}
      </TitleBar>
      <ProjectTree
        open={tree}
        current={session?.id ?? null}
        onOpen={(p, sessionId) => {
          setTree(false);
          setTaskId(null);
          openSession(p, sessionId);
        }}
        onClose={() => setTree(false)}
        onDeleted={ws.afterDelete}
      />
      <Tabs
        className="tabs"
        orientation="vertical"
        value={shown}
        onValueChange={(v) => {
          setTab(v as TabName);
          if (v === 'chat') setTaskId(null);
        }}
      >
        <Split
          view={view}
          board={
            <div className="board">
              <ProjectPicker
                projects={ws.projects}
                project={project}
                waiting={cards}
                onProject={(p) =>
                  guard(() => {
                    setTaskId(null);
                    void talk(ws.selectProject(p));
                  })
                }
                onOpenFolder={openFolder}
                onOpenList={ws.refreshProjects}
                onManage={() => setTree(true)}
              />
              <TabList label={t('board.lead')}>{row('chat', t('board.lead'))}</TabList>
              <Board
                board={board}
                project={project}
                session={session}
                sessions={sessions}
                members={members}
                taskId={shown === 'task' ? taskId : null}
                onTask={openTask}
                onLead={openLead}
              />
              <div className="board-tools">
                <TabList strip label={t('board.tools')}>
                  {TABS.filter((value) => value !== 'chat').map((value) => row(value, t(`tab.${value}`)))}
                </TabList>
              </div>
            </div>
          }
        >
          <aside className="panel">
            <Elsewhere project={project} session={session} waiting={cards} onOpen={openPlace} />
            {/* Kept mounted so a reply streaming in keeps its first words while another tab is open */}
            <TabPanel value="chat" className="tab-body" forceMount>
              {session ? (
                <Chat
                  first={first}
                  bar={
                    <SessionBar
                      sessions={sessions}
                      session={session}
                      listing={listing}
                      onListing={setListing}
                      onSession={(s) => void talk(ws.selectSession(s))}
                      onNew={newSession}
                    />
                  }
                  members={members}
                  session={session}
                  mode={project!.mode}
                  onMode={ws.setMode}
                  commands={[
                    { name: 'clear', label: t('chat.newSession'), run: newSession },
                    { name: 'log', label: t('tab.log'), run: () => setTab('log') },
                    { name: 'memory', label: t('tab.memory'), run: () => setTab('memory') },
                    { name: 'workflow', label: t('tab.workflow'), run: () => setTab('workflow') },
                    { name: 'connect', label: t('tab.connect'), run: () => setTab('connect') },
                  ]}
                  onTask={openTask}
                  onConnect={() => setTab('connect')}
                  show={card}
                />
              ) : (
                start(welcome)
              )}
            </TabPanel>
            <TabPanel value="task" className="tab-body" aria-label={task?.title}>
              {project && task && (
                <TaskWindow
                  key={task.id}
                  projectId={project.id}
                  task={task}
                  members={members}
                  show={card}
                  onLog={openLog}
                  onChanges={setChanges}
                  onConnect={() => setTab('connect')}
                  onWorkflow={(k) =>
                    guard(() => {
                      setKind(k);
                      setTab('workflow');
                    })
                  }
                />
              )}
            </TabPanel>
            <TabPanel value="log" className="tab-body">
              {!session ? (
                start()
              ) : (
                <Log
                  key={session.id}
                  session={session}
                  members={members}
                  taskId={logTask}
                  onTask={setLogTask}
                  only={logOnly}
                  onOnly={setLogOnly}
                  onChanges={setChanges}
                />
              )}
            </TabPanel>
            {/* Kept so a look at another tab loses neither the document nor the place in it */}
            <KeptPanel {...kept('memory')}>
              {!project ? (
                start()
              ) : (
                <Memory
                  key={project.id}
                  projectId={project.id}
                  members={members}
                  active={tab === 'memory'}
                  view={memoryView}
                  onView={setMemoryView}
                  memberId={memoryOf}
                  onMember={setMemoryOf}
                />
              )}
            </KeptPanel>
            {/* Kept so unsaved edits survive a look at another tab */}
            <KeptPanel {...kept('workflow')}>
              {!project ? (
                start()
              ) : (
                <WorkflowView
                  project={project}
                  members={members}
                  kind={kind}
                  onKind={setKind}
                  active={tab === 'workflow'}
                  onDirty={setWorkflowDirty}
                />
              )}
            </KeptPanel>
            {/* Drawn only while it is open: the camp costs power to keep moving */}
            <TabPanel value="crew" className="tab-body">
              {!project ? (
                start()
              ) : (
                <CampSide
                  members={members}
                  project={project}
                  session={session}
                  view={view}
                  onLog={openLog}
                  onCard={openCard}
                  onMemory={(id) => {
                    setMemoryOf(id);
                    setMemoryView('agents');
                    setTab('memory');
                  }}
                />
              )}
            </TabPanel>
            <TabPanel value="connect" className="tab-body">
              <Connections onCrew={project ? () => setTab('crew') : null} />
            </TabPanel>
          </aside>
        </Split>
      </Tabs>
      {leaving && (
        <Confirm
          label={t('app.unsaved')}
          text={t('app.unsavedSwitch')}
          actions={[
            {
              label: t('action.switch'),
              danger: true,
              run: () => {
                leaving();
                setLeaving(null);
              },
            },
          ]}
          onCancel={() => setLeaving(null)}
        />
      )}
      {quitting && (
        <Confirm
          label={t('quit.title')}
          text={quitting.tasks ? t('quit.tasks', { n: quitting.tasks }) : t('quit.answering')}
          actions={[{ label: t('quit.yes'), danger: true, run: () => void call('window.quit') }]}
          cancel={t('quit.no')}
          onCancel={() => setQuitting(null)}
        />
      )}
      <Changes
        target={changes}
        waiting={here.length > 0}
        onClose={() => setChanges(null)}
        onAnswer={() => openCard()}
      />
    </div>
  );
}
