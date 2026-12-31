import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ReactFlow,
  Background,
  BaseEdge,
  ControlButton,
  Controls,
  EdgeLabelRenderer,
  Handle,
  Position,
  applyNodeChanges,
  getBezierPath,
  useNodesInitialized,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
  type NodeChange,
  type EdgeChange,
  type Connection,
  type ReactFlowInstance,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import type { CrewMember } from '../../backend/domain/crew';
import type { Project } from '../../backend/domain/records';
import type { Step } from '../../backend/domain/workflow';
import type { Say } from '../../shared';
import { call, onChanged } from '../api';
import { Button } from '../ui/Button';
import { Choice } from '../ui/Choice';
import { Confirm } from '../ui/Confirm';
import { Toolbar, ToolbarEnd } from '../ui/Toolbar';
import { NameWorkflow } from './NameWorkflow';
import { StepSettings } from './StepSettings';
import { FitIcon } from './Icons';
import { HIDE_MARK } from './WikiGraph';
import { say } from '../locale';
import { canFollow, freeBelow, nextId, reworkOf, shift } from '../steps';
import { t } from '../lang';

type Kind = Awaited<ReturnType<typeof call<'workflows.kinds'>>>[number];
type Read = Awaited<ReturnType<typeof call<'workflows.read'>>>;
type StepNode = Node<{ step: Step; member?: CrewMember; back?: string; early?: boolean }, 'step'>;
type LinkEdge = Edge<{ remove: () => void }, 'link'>;
type Layout = Record<string, { x: number; y: number }>;

// The workflow tab: one of the project's saved workflows or the samples, drawn as nodes and saved as a new version
export function WorkflowView({
  project,
  members,
  kind,
  onKind,
  active,
  onDirty,
}: {
  project: Project;
  members: CrewMember[];
  kind: string;
  onKind: (k: string) => void;
  active: boolean;
  onDirty: (dirty: boolean) => void;
}) {
  const [kinds, setKinds] = useState<Kind[]>([]);
  const [w, setW] = useState<Read | null>(null);
  const [steps, setSteps] = useState<Step[]>([]);
  const [nodes, setNodes] = useState<StepNode[]>([]);
  // What the last save said; saved: the version it made and the one it took the place of, so it can be taken back
  const [note, setNote] = useState<{ text: string; made?: boolean; saved?: { version: number; before: Read } } | null>(
    null,
  );
  // Unsaved edits are marked, so leaving them behind is a known choice
  const [dirty, setDirty] = useState(false);
  useEffect(() => onDirty(dirty), [dirty]);
  // The kind picked while edits were unsaved, waiting for the user to let them go
  const [leaveFor, setLeaveFor] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [asking, setAsking] = useState<'discard' | 'shipped' | 'delete' | null>(null);
  const [naming, setNaming] = useState<'copy' | 'rename' | null>(null);
  const [focus, setFocus] = useState<'name' | 'does' | null>(null);
  // The canvas's own selection, so a click, the keyboard, and the mark on the box agree
  const picked = nodes.find((n) => n.selected)?.id;
  const step = steps.find((s) => s.id === picked);
  const [flow, setFlow] = useState<ReactFlowInstance<StepNode, LinkEdge> | null>(null);
  const fitted = useRef(true);
  const canvas = useRef<HTMLDivElement>(null);
  const pickedNow = useRef(picked);
  pickedNow.current = picked;
  // Fitted until the user moves the view themselves; from then on it only moves to keep the picked step in sight
  const settle = useCallback(() => {
    if (!flow || !canvas.current) return;
    if (fitted.current) fit(flow, canvas.current, pickedNow.current);
    else reveal(flow, canvas.current, pickedNow.current);
  }, [flow]);
  useEffect(() => {
    if (!flow || !canvas.current) return;
    // A canvas drawn anew, as when the tab opens again, starts fitted
    fitted.current = true;
    const watch = new ResizeObserver(settle);
    watch.observe(canvas.current);
    return () => watch.disconnect();
  }, [flow, settle]);
  useEffect(() => {
    if (flow && canvas.current) reveal(flow, canvas.current, picked);
  }, [picked, flow]);

  // The names follow a language change, which the main process announces as a workflows change
  useEffect(() => {
    let here = true;
    const list = async () => {
      const all = await call('workflows.kinds', { projectId: project.id });
      if (here) setKinds(all);
    };
    void list();
    const off = onChanged((topic) => topic === 'workflows' && void list());
    return () => {
      here = false;
      off();
    };
  }, [project.id]);
  // The project and kind last asked for; a reply for an earlier pick is dropped
  const asked = useRef('');
  const opening = useRef<string | null>(null);
  const labelOf = useRef('');
  async function load() {
    const key = `${project.id}/${kind}`;
    asked.current = key;
    const read = await call('workflows.read', { projectId: project.id, kind }).catch(() => null);
    if (asked.current !== key) return;
    // Deleted, or another project's
    if (!read) return onKind('code');
    setW(read);
    setSteps(read.rules.steps);
    setNodes(
      toNodes(read.rules.steps, (read.layout ?? {}) as Layout).map((n) => ({
        ...n,
        selected: n.id === pickedNow.current,
      })),
    );
    setDirty(false);
    // Someone else's version is in force since, so there is nothing of the user's own to take back
    setNote((said) => (said?.made || said?.saved?.version === read.version ? said : null));
    fitted.current = true;
  }
  useEffect(() => {
    void load();
    // What was said of a copy just saved is about the workflow that opens
    setNote(opening.current === kind ? { text: t('wf.created', { label: labelOf.current }), made: true } : null);
    opening.current = null;
  }, [project.id, kind]);
  // A version 리드 saves shows at once; unsaved edits stay, and saving them is refused as stale
  useEffect(() => onChanged((topic) => topic === 'workflows' && !dirty && load()), [project.id, kind, dirty]);

  // Nodes carry the step, so edits in the side panel show on the canvas at once
  const shown = useMemo(
    () =>
      nodes.flatMap((n) => {
        const step = steps.find((s) => s.id === n.id);
        if (!step) return [];
        const member = members.find((m) => m.key === step.role);
        const back = steps.find((s) => s.id === reworkOf(n.id, steps))?.label;
        // Said only when another step starts the task too, since that is easily a link forgotten
        const early = !step.after.length && steps.some((s) => s !== step && !s.after.length);
        return [{ ...n, data: { step, member, back, early } }];
      }),
    [nodes, steps, members],
  );
  const [link, setLink] = useState<string | null>(null);
  const label = (id: string) => steps.find((s) => s.id === id)?.label ?? id;
  const unlink = (from: string, to: string) =>
    edit(to, { after: steps.find((s) => s.id === to)!.after.filter((a) => a !== from) });
  const edges: LinkEdge[] = steps.flatMap((s) =>
    s.after.map((a) => ({
      id: `${a}->${s.id}`,
      source: a,
      target: s.id,
      type: 'link',
      selected: link === `${a}->${s.id}`,
      ariaLabel: `${label(a)} → ${s.label}`,
      data: { remove: () => unlink(a, s.id) },
    })),
  );
  // What the last save said no longer holds once something changes
  const touch = () => {
    setDirty(true);
    setNote(null);
  };
  const edit = (id: string, change: Partial<Step>) => {
    touch();
    setSteps((all) => all.map((s) => (s.id === id ? { ...s, ...change } : s)));
  };

  function onConnect(c: Connection) {
    if (c.source && c.target)
      edit(c.target, { after: [...new Set([...steps.find((s) => s.id === c.target)!.after, c.source])] });
  }
  function onEdgesChange(changes: EdgeChange[]) {
    for (const ch of changes) {
      if (ch.type === 'remove') unlink(...(ch.id.split('->') as [string, string]));
      if (ch.type === 'select') setLink(ch.selected ? ch.id : null);
    }
  }
  function onNodesChange(changes: NodeChange<StepNode>[]) {
    // A drag's last change repeats where the step already is; the arrow keys send only that one, with a new place
    const moved = (ch: NodeChange<StepNode>) => {
      const at = ch.type === 'position' ? nodes.find((n) => n.id === ch.id)?.position : undefined;
      return ch.type === 'position' && !!ch.position && (ch.position.x !== at?.x || ch.position.y !== at?.y);
    };
    if (changes.some((ch) => ch.type === 'remove' || moved(ch))) touch();
    const gone = changes.flatMap((ch) => (ch.type === 'remove' ? [ch.id] : []));
    if (gone.length)
      setSteps((all) =>
        all
          .filter((s) => !gone.includes(s.id))
          .map((s) => ({
            ...s,
            after: s.after.filter((a) => !gone.includes(a)),
            rework: gone.includes(s.rework ?? '') ? undefined : s.rework,
          })),
      );
    setNodes((ns) => applyNodeChanges(changes, ns));
  }
  // Lays every node out again by order, for when hand-placed nodes have got tangled
  function tidy() {
    const auto = arrange(steps, Object.fromEntries(flow?.getNodes().map((n) => [n.id, n.measured?.height ?? 0]) ?? []));
    fitted.current = true;
    setNodes((ns) => ns.map((n) => ({ ...n, position: auto[n.id] ?? n.position })));
    touch();
    requestAnimationFrame(settle);
  }
  function refit() {
    fitted.current = true;
    settle();
  }
  // After the picked step, or else the lowest, so it has its place in the order from the start
  function addStep() {
    const id = nextId(steps);
    touch();
    const role = members.find((m) => m.status === 'hired' && !m.kept)?.key ?? members[0].key;
    const low = nodes.reduce<StepNode | null>((a, n) => (a && a.position.y >= n.position.y ? a : n), null);
    const from = nodes.find((n) => n.selected) ?? low;
    const after = from ? [from.id] : [];
    setSteps((all) => [
      ...all,
      { id, role, label: t('wf.newStep'), does: '', after, verdict: false, loops: 3, requires: [] },
    ]);
    const box = (n: StepNode) => ({ ...n.position, width: token('--w-node'), height: heightOf(n) });
    const position = from
      ? freeBelow(box(from), nodes.map(box), { x: token('--sp-4'), y: token('--sp-8') })
      : { x: 0, y: 0 };
    setNodes((ns) => [
      ...ns.map((n) => ({ ...n, selected: false })),
      { id, type: 'step', position, data: { step: null as never }, selected: true },
    ]);
    fitted.current = true;
    setFocus('name');
  }
  // Whatever is put in force is a version of its own, so it can be taken back the same way
  async function put(rules: Read['rules'], layout: Layout | undefined, said: (v: number) => string, reason?: string) {
    const before = w!;
    const at = asked.current;
    const r = await call('workflows.save', {
      projectId: project.id,
      kind,
      base: before.version,
      rules,
      layout,
      reason,
    });
    // The user went on to another kind or project meanwhile
    if (asked.current !== at) return false;
    if (r.ok) {
      setNote({ text: said(r.version), saved: { version: r.version, before } });
      return true;
    }
    setNote({ text: r.problems.map(say).join(' / ') });
    // The step it is about opens where it can be put right
    const first = (r.problems as Say[]).find((p) => p.id);
    if (first) setNodes((ns) => ns.map((n) => ({ ...n, selected: n.id === first.id })));
    if (first?.code === 'wf.noDoes') setFocus('does');
    return false;
  }
  // What is on the canvas now, as it would be saved
  const drawn = () => ({
    // A check sends rework to the nearest making step it follows, so the links alone decide it
    steps: steps.map((s) => ({ ...s, rework: s.verdict ? reworkOf(s.id, steps) : undefined })),
    layout: Object.fromEntries(
      nodes.map((n) => [n.id, { x: Math.round(n.position.x), y: Math.round(n.position.y) }]),
    ) as Layout,
  });
  async function save() {
    const { steps, layout } = drawn();
    if (!(await put({ ...w!.rules, steps }, layout, (v) => t('wf.saved', { v })))) return;
    setDirty(false);
    const at = asked.current;
    const read = await call('workflows.read', { projectId: project.id, kind });
    if (asked.current === at) setW(read);
  }
  // The edits go into the copy, and the workflow they were made on stays as it was last saved
  async function copy(label: string, use: string) {
    const { steps, layout } = drawn();
    const r = await call('workflows.create', { projectId: project.id, label, use, from: { steps }, layout });
    if (!r.ok) return r.problems as Say[];
    opening.current = r.kind;
    labelOf.current = label;
    setDirty(false);
    onKind(r.kind);
    return null;
  }
  async function rename(label: string, use: string) {
    const before = w!;
    const at = asked.current;
    const r = await call('workflows.save', {
      projectId: project.id,
      kind,
      base: before.version,
      rules: { ...before.rules, label, use: use || label },
      layout: (before.layout ?? undefined) as Layout | undefined,
    });
    if (!r.ok) return r.problems as Say[];
    if (asked.current !== at) return null;
    setNote({ text: t('wf.renamed', { v: r.version }), saved: { version: r.version, before } });
    await load();
    return null;
  }
  async function remove() {
    setDirty(false);
    await call('workflows.remove', { projectId: project.id, kind });
  }
  async function toShipped() {
    if (await put(w!.shipped!, undefined, (v) => t('wf.restored', { v }), t('wf.reasonShipped'))) await load();
  }
  async function takeBack(before: Read) {
    const layout = (before.layout ?? undefined) as Layout | undefined;
    const reason = t('wf.reasonUndone', { v: before.version });
    if (await put(before.rules, layout, (v) => t('wf.undone', { v }), reason)) await load();
  }

  const kindOptions = kinds.map((k) => ({
    value: k.kind,
    label: k.label,
    hint: k.sample || k.use === k.label ? undefined : k.use,
    group: t(k.sample ? 'wf.samples' : 'wf.mine'),
  }));
  const now = kinds.find((k) => k.kind === kind);
  const own = now && !now.sample;
  const pickKind = (k: string) => (dirty && k !== kind ? setLeaveFor(k) : onKind(k));
  const version = w?.version ?? 0;
  const state = dirty
    ? t('wf.dirty')
    : own
      ? t('wf.own', { v: version })
      : w?.shipped
        ? t('wf.changed', { v: version })
        : version
          ? t('wf.same', { v: version })
          : t('wf.shipped');
  return (
    <section className="workflow-view" aria-label={t('wf.editor')}>
      <Toolbar title={t('tab.workflow')}>
        <div className="workflow-pick">
          <Choice wide label={t('wf.kind')} value={kind} options={kindOptions} onChange={pickKind} />
        </div>
        <ToolbarEnd>
          <Button onClick={tidy}>{t('wf.tidy')}</Button>
          <Button onClick={addStep}>{t('wf.addStep')}</Button>
          <Button
            // Green only once there is something to save, so a clean editor does not look like unsaved work
            variant={dirty ? 'primary' : 'secondary'}
            dirty={dirty}
            disabled={!dirty}
            title={dirty ? t('wf.dirty') : t('wf.version', { v: version })}
            onClick={() => void save()}
          >
            {t('action.save')}
          </Button>
        </ToolbarEnd>
      </Toolbar>
      {leaveFor && (
        <Confirm
          label={t('app.unsaved')}
          text={t('wf.unsavedSwitch')}
          actions={[
            {
              label: t('action.switch'),
              danger: true,
              run: () => {
                onKind(leaveFor);
                setLeaveFor(null);
              },
            },
          ]}
          onCancel={() => setLeaveFor(null)}
        />
      )}
      {removing && (
        <Confirm
          label={t('wf.removeStep')}
          text={t('wf.removeAsk', { label: label(removing) })}
          actions={[
            {
              label: t('action.delete'),
              danger: true,
              run: () => {
                onNodesChange([{ type: 'remove', id: removing }]);
                setRemoving(null);
              },
            },
          ]}
          onCancel={() => setRemoving(null)}
        />
      )}
      {asking && (
        <Confirm
          label={t(ASK[asking])}
          text={
            asking === 'delete'
              ? say({ code: 'confirm.deleteWorkflow', label: now?.label })
              : t(asking === 'discard' ? 'wf.discardAsk' : 'wf.toShippedAsk')
          }
          actions={[
            {
              label: asking === 'delete' ? t('action.delete') : t(ASK[asking]),
              danger: asking !== 'shipped',
              run: () => {
                setAsking(null);
                if (asking === 'shipped') return void toShipped();
                if (asking === 'delete') return void remove();
                setNote(null);
                void load();
              },
            },
          ]}
          onCancel={() => setAsking(null)}
        />
      )}
      {naming && w && (
        <NameWorkflow
          title={t(naming === 'copy' ? 'wf.saveAs' : 'wf.rename')}
          label={naming === 'copy' ? t('wf.saveAsName', { label: now?.label ?? '' }) : w.rules.label}
          use={naming === 'copy' ? '' : w.rules.use}
          onSave={naming === 'copy' ? copy : rename}
          onClose={() => setNaming(null)}
        />
      )}
      {/* One line whatever it says, so the canvas under it does not move */}
      <p className={`workflow-note${note ? (note.saved || note.made ? ' ok' : ' bad') : ''}`}>
        <span role="status">{note?.text ?? state}</span>
        {dirty && (
          <Button variant="link" size="sm" onClick={() => setAsking('discard')}>
            {t('wf.discard')}
          </Button>
        )}
        {!dirty && note?.saved && (
          <Button variant="link" size="sm" onClick={() => void takeBack(note.saved!.before)}>
            {t('wf.undo')}
          </Button>
        )}
        {!dirty && !note?.saved && w?.shipped && (
          <Button variant="link" size="sm" onClick={() => setAsking('shipped')}>
            {t('wf.toShipped')}
          </Button>
        )}
        <span className="workflow-more">
          <Button variant="link" size="sm" onClick={() => setNaming('copy')}>
            {t('wf.saveAs')}
          </Button>
          {/* A name is saved at once, so edits still on the canvas are settled first */}
          {own && !dirty && (
            <Button variant="link" size="sm" onClick={() => setNaming('rename')}>
              {t('wf.rename')}
            </Button>
          )}
          {own && (
            <Button variant="link" size="sm" tone="danger" onClick={() => setAsking('delete')}>
              {t('action.delete')}
            </Button>
          )}
        </span>
      </p>
      <div className="workflow-body">
        <div className="workflow-canvas" ref={canvas}>
          {/* A hidden canvas has no size to fit nodes to, so it is drawn only while the tab shows; the steps stay in state */}
          {active && (
            <ReactFlow
              nodes={shown}
              edges={edges}
              nodeTypes={NODE_TYPES}
              onNodesChange={onNodesChange}
              onEdgesChange={onEdgesChange}
              onConnect={onConnect}
              // A link that would send the steps round in a circle does not take
              isValidConnection={(c) => canFollow(c.source, c.target, steps)}
              // A drag only moves a step; opening its settings would refit the canvas under the pointer
              selectNodesOnDrag={false}
              edgeTypes={EDGE_TYPES}
              colorMode="light"
              proOptions={HIDE_MARK}
              ariaLabelConfig={{
                'node.a11yDescription.default': t('wf.nodeHow'),
                'node.a11yDescription.keyboardDisabled': t('wf.nodeHow'),
                'edge.a11yDescription.default': t('wf.linkHow'),
                'controls.zoomIn.ariaLabel': t('wf.zoomIn'),
                'controls.zoomOut.ariaLabel': t('wf.zoomOut'),
              }}
              fitView
              onInit={setFlow}
              onMoveEnd={(e) => e && flow && canvas.current && !inSight(flow, canvas.current) && refit()}
              onMoveStart={(e) => {
                if (e) fitted.current = false;
              }}
              fitViewOptions={FIT}
              deleteKeyCode={['Backspace', 'Delete']}
              // A step goes with its words and links, so the keys ask as the button does
              onBeforeDelete={async ({ nodes: gone }) => {
                if (gone.length) setRemoving(gone[0].id);
                return !gone.length;
              }}
            >
              <Background />
              <Controls showInteractive={false} showFitView={false} orientation="horizontal" position="top-right">
                <ControlButton onClick={refit} title={t('wf.fit')} aria-label={t('wf.fit')}>
                  <FitIcon />
                </ControlButton>
              </Controls>
              <Measured of={nodes} then={settle} />
            </ReactFlow>
          )}
        </div>
        {step && (
          <StepSettings
            key={step.id}
            step={step}
            steps={steps}
            members={members}
            focus={focus}
            onFocused={() => setFocus(null)}
            onEdit={(change) => edit(step.id, change)}
            onRemove={() => setRemoving(step.id)}
          />
        )}
      </div>
    </section>
  );
}

const ASK = { discard: 'wf.discard', shipped: 'wf.toShipped', delete: 'wf.delete' } as const;

function StepBox({ data }: NodeProps<StepNode>) {
  const { step, member, back, early } = data;
  const idle = !step.does.trim();
  return (
    <div
      className="workflow-node"
      data-lacks={idle || (step.verdict && !back) || undefined}
      aria-label={t('wf.node', { label: step.label })}
    >
      <Handle type="target" position={Position.Top} />
      {/* The role shows only when the step's name does not already say it */}
      {!step.label.startsWith(member?.role ?? step.role) && (
        <div className="workflow-role">{member?.role ?? step.role}</div>
      )}
      <div>{step.label}</div>
      {idle && <div className="muted">{t('wf.needsDoes')}</div>}
      {early && <div className="muted">{t('wf.early')}</div>}
      {step.verdict && <div className="muted">{back ? t('wf.back', { back, n: step.loops }) : t('wf.connect')}</div>}
      <Handle type="source" position={Position.Bottom} />
    </div>
  );
}
const NODE_TYPES = { step: StepBox };
// Fits the whole flow but never enlarges past real size, nor shrinks a node's words past reading
const FIT = { maxZoom: 1, minZoom: 0.7, padding: 0.15 };
type Flow = ReactFlowInstance<StepNode, LinkEdge>;
const token = (name: string) => parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name));
const heightOf = (n: StepNode) => n.measured?.height ?? token('--h-node');

// Calls back once every node of a new set has its size, which nothing can be fitted to before
function Measured({ of, then }: { of: StepNode[]; then: () => void }) {
  const ready = useNodesInitialized();
  const set = of.map((n) => n.id).join();
  useEffect(() => {
    if (ready) then();
  }, [ready, set, then]);
  return null;
}

// A flow too big to fit readably shows the picked step, or without one starts from its first row, so the work reads from
// the top and the rest is a pan away
function fit(flow: Flow, canvas: HTMLElement, picked: string | undefined) {
  const nodes = flow.getNodes();
  const { clientWidth: width, clientHeight: height } = canvas;
  if (!nodes.length || !width || !height) return;
  const all = flow.getNodesBounds(nodes);
  const gap = token('--sp-4');
  const zoom = Math.max(
    FIT.minZoom,
    Math.min(FIT.maxZoom, (width - 2 * gap) / all.width, (height - 2 * gap) / all.height),
  );
  const focus = nodes.filter((n) => (picked ? n.id === picked : n.position.y === all.y));
  const at = flow.getNodesBounds(focus.length ? focus : nodes);
  void flow.setViewport({
    x: shift(width, gap, zoom, all.x, all.width, at.x + at.width / 2),
    y: shift(height, gap, zoom, all.y, all.height, at.y + at.height / 2),
    zoom,
  });
}

// Each node's place in the canvas, as it is drawn now
function placed(flow: Flow, nodes: StepNode[]) {
  const { x, y, zoom } = flow.getViewport();
  return nodes.map((n) => ({
    left: n.position.x * zoom + x,
    top: n.position.y * zoom + y,
    right: (n.position.x + token('--w-node')) * zoom + x,
    bottom: (n.position.y + heightOf(n)) * zoom + y,
  }));
}

// Whether any step still shows, by at least a gap's width
function inSight(flow: Flow, canvas: HTMLElement) {
  const gap = token('--sp-4');
  return placed(flow, flow.getNodes()).some(
    (n) => n.right > gap && n.bottom > gap && n.left < canvas.clientWidth - gap && n.top < canvas.clientHeight - gap,
  );
}

// Moves the view just far enough to show the whole picked step
function reveal(flow: Flow, canvas: HTMLElement, picked: string | undefined) {
  const [at] = placed(
    flow,
    flow.getNodes().filter((n) => n.id === picked),
  );
  if (!at) return;
  const gap = token('--sp-4');
  const by = (from: number, to: number, room: number) =>
    from < gap ? gap - from : to > room - gap ? Math.max(room - gap - to, gap - from) : 0;
  const [dx, dy] = [by(at.left, at.right, canvas.clientWidth), by(at.top, at.bottom, canvas.clientHeight)];
  const { x, y, zoom } = flow.getViewport();
  if (dx || dy) void flow.setViewport({ x: x + dx, y: y + dy, zoom });
}

// A picked link shows its own remove button, so nothing else on the screen is needed to cut one
function LinkLine({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  selected,
  data,
}: EdgeProps<LinkEdge>) {
  const [line, x, y] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition });
  return (
    <>
      <BaseEdge id={id} path={line} />
      {selected && (
        <EdgeLabelRenderer>
          <Button
            variant="primary"
            tone="danger"
            size="sm"
            iconOnly
            className="workflow-unlink nodrag nopan"
            style={{ transform: `translate(-50%, -50%) translate(${x}px, ${y}px)` }}
            aria-label={t('wf.disconnect')}
            onClick={data?.remove}
          >
            ×
          </Button>
        </EdgeLabelRenderer>
      )}
    </>
  );
}
const EDGE_TYPES = { link: LinkLine };

// Saved positions where there are some; the canvas fills in each node's step from the steps in state
function toNodes(steps: Step[], layout: Layout): StepNode[] {
  const auto = arrange(steps);
  return steps.map((s) => ({ id: s.id, type: 'step', position: layout[s.id] ?? auto[s.id], data: { step: s } }));
}

// Rows by how many steps come before, each row centered, since the panel is tall and narrow; a row starts below the tallest node above it
function arrange(steps: Step[], heights: Record<string, number> = {}): Layout {
  const [width, gap, rowGap, least] = [token('--w-node'), token('--sp-4'), token('--sp-8'), token('--h-node')];
  const depth = (id: string, seen: string[] = []): number => {
    const s = steps.find((x) => x.id === id);
    const before = (s?.after ?? []).filter((a) => !seen.includes(a));
    return before.length ? 1 + Math.max(...before.map((a) => depth(a, [...seen, id]))) : 0;
  };
  const rows: Record<number, string[]> = {};
  for (const s of steps) (rows[depth(s.id)] ??= []).push(s.id);
  const out: Layout = {};
  let y = 0;
  for (const d of Object.keys(rows)
    .map(Number)
    .sort((a, b) => a - b)) {
    rows[d].forEach((id, i) => (out[id] = { x: (i - (rows[d].length - 1) / 2) * (width + gap), y }));
    y += Math.max(...rows[d].map((id) => Math.max(heights[id] ?? 0, least))) + rowGap;
  }
  return out;
}
