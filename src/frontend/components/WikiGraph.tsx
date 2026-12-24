import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ReactFlow,
  ReactFlowProvider,
  Background,
  Controls,
  Handle,
  Position,
  useReactFlow,
  useStore,
  type Edge,
  type FitViewOptions,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import type { call } from '../api';
import { t } from '../lang';
import { type Box, legible, spread } from '../spread';
import { still } from '../stick';

export type Graph = Awaited<ReturnType<typeof call<'wiki.graph'>>>;
// lit: pointed at, open, or found; near: linked to it; dim: neither, while another is lit
type Light = 'lit' | 'near' | 'dim' | undefined;
type DocNode = Node<{ title: string; missing: boolean; titled: boolean; light: Light }, 'doc'>;

// The library's corner link is left out of a canvas the user works in
export const HIDE_MARK = { hideAttribution: true };

// Room for a title standing at the edge, and on top for the zoom buttons as well
const EDGE = 28;
const TOP = 48;
// A canvas next to nothing still gives the graph a shape
const LEAST = 100;
const FIT = {
  maxZoom: 1,
  padding: { top: `${TOP}px`, bottom: `${EDGE}px`, x: `${EDGE}px` },
} satisfies FitViewOptions;

// The wiki as a graph: each [[link]] a line, and a dashed document is a topic linked to but not written
export function WikiGraph({
  graph,
  found,
  open,
  onOpen,
  onClose,
}: {
  graph: Graph;
  // The documents a search found; null when there is none
  found: string[] | null;
  open: string | null;
  onOpen: (title: string) => void;
  onClose: () => void;
}) {
  const el = useRef<HTMLDivElement>(null);
  // The canvas as it was first drawn, which gives the graph its shape; resized later, the graph is only fitted again
  const [frame, setFrame] = useState<Box | null>(null);
  useLayoutEffect(() => {
    const { clientWidth: w, clientHeight: h } = el.current!;
    setFrame({ w: Math.max(w - 2 * EDGE, LEAST), h: Math.max(h - TOP - EDGE, LEAST) });
  }, []);
  return (
    <div ref={el} className="wiki-graph" aria-label={t('memory.graphLabel')}>
      {frame && (
        <ReactFlowProvider>
          <Canvas graph={graph} found={found} open={open} onOpen={onOpen} onClose={onClose} frame={frame} />
        </ReactFlowProvider>
      )}
    </div>
  );
}

function Canvas({
  graph,
  found,
  open,
  onOpen,
  onClose,
  frame,
}: Parameters<typeof WikiGraph>[0] & {
  frame: Box;
}) {
  const flow = useReactFlow();
  const zoom = Math.min(
    1,
    useStore((s) => s.transform[2]),
  );
  const width = useStore((s) => s.width);
  const height = useStore((s) => s.height);
  const [pointed, setPointed] = useState<string | null>(null);
  // Zoomed or moved by hand, the canvas keeps where the user put it
  const moved = useRef(false);

  const { boxes, at, order, near } = useMemo(() => {
    const boxes = measure(graph.nodes.map((n) => n.title));
    const near: Record<string, Set<string>> = Object.fromEntries(graph.nodes.map((n) => [n.title, new Set()]));
    for (const e of graph.edges) {
      near[e.from].add(e.to);
      near[e.to].add(e.from);
    }
    // Zoomed out, the most linked documents keep their titles longest, and those written before those that are not
    const order = [...graph.nodes]
      .sort((a, b) => Number(a.missing) - Number(b.missing) || near[b.title].size - near[a.title].size)
      .map((n) => n.title);
    return { boxes, near, order, at: spread(boxes, graph.edges, frame) };
  }, [graph, frame]);

  const step = Math.round(zoom * 25) / 25;
  const shown = useMemo(() => legible(order, at, boxes, step), [order, at, boxes, step]);

  // What the canvas was last fitted for; hidden and shown again as it was, it stays as the user left it
  const fitted = useRef<unknown[]>([]);
  useEffect(() => {
    const now = [width, height, at, open];
    if (!width || !height || now.every((v, i) => v === fitted.current[i])) return;
    fitted.current = now;
    const duration = still() ? 0 : 200;
    if (open && at[open] && moved.current)
      void flow.setCenter(at[open].x, at[open].y, { zoom: flow.getZoom(), duration });
    // An open document takes half the canvas, so what is left shows it with those it is linked to, their titles in reach
    else if (open && at[open])
      void flow.fitView({ ...FIT, minZoom: 0.75, nodes: [open, ...near[open]].map((id) => ({ id })), duration });
    else if (!moved.current) void flow.fitView({ ...FIT, duration });
  }, [width, height, at, open]);

  const lit = pointed ? [pointed] : (found ?? (open ? [open] : []));
  const lightOf = (title: string): Light => {
    if (lit.includes(title)) return 'lit';
    if (!found || pointed) for (const one of lit) if (near[one]?.has(title)) return 'near';
    return pointed || found ? 'dim' : undefined;
  };
  const nodes: DocNode[] = graph.nodes.map(({ title, missing }) => {
    const light = lightOf(title);
    return {
      id: title,
      type: 'doc',
      position: at[title],
      width: boxes[title].w,
      height: boxes[title].h,
      selected: title === open,
      zIndex: light === 'lit' ? 2 : light === 'near' ? 1 : 0,
      // The room a title takes reaches past a bare dot, and only what is drawn answers the pointer
      style: { pointerEvents: 'none' },
      data: { title, missing, light, titled: shown.has(title) || light === 'lit' || light === 'near' },
    };
  });
  const edges: Edge[] = graph.edges.map((e) => {
    const on = !(found && !pointed) && (lit.includes(e.from) || lit.includes(e.to));
    const light = on ? 'lit' : pointed || found ? 'dim' : '';
    return { id: `${e.from}->${e.to}`, source: e.from, target: e.to, className: light && `wiki-line-${light}` };
  });

  return (
    <ReactFlow
      style={{ '--unzoom': 1 / zoom } as React.CSSProperties}
      nodes={nodes}
      edges={edges}
      nodeTypes={NODE_TYPES}
      nodeOrigin={[0.5, 0.5]}
      // A click and the Enter key both select, and a selected document opens; the empty canvas and Escape let it go
      onNodesChange={(changes) => {
        const picks = changes.flatMap((c) => (c.type === 'select' ? [c] : []));
        const picked = picks.find((c) => c.selected);
        if (picked) onOpen(picked.id);
        else if (picks.length) onClose();
      }}
      onNodeMouseEnter={(_, n) => setPointed(n.id)}
      onNodeMouseLeave={() => setPointed(null)}
      // The keyboard lights a document as the pointer does; a click's own focus must leave alone what it is pressing
      onFocus={(e) => e.target.matches('.react-flow__node:focus-visible') && setPointed(e.target.dataset.id!)}
      onBlur={() => setPointed(null)}
      // A press moves nothing yet, so only what does counts
      onMove={(event) => event && (moved.current = true)}
      nodesDraggable={false}
      nodesConnectable={false}
      edgesFocusable={false}
      defaultEdgeOptions={{ type: 'straight' }}
      colorMode="light"
      proOptions={HIDE_MARK}
      minZoom={0.1}
      ariaLabelConfig={{
        'controls.zoomIn.ariaLabel': t('graph.zoomIn'),
        'controls.zoomOut.ariaLabel': t('graph.zoomOut'),
        'controls.fitView.ariaLabel': t('graph.fit'),
      }}
      fitView
      fitViewOptions={FIT}
    >
      <Background />
      <Controls
        showInteractive={false}
        orientation="horizontal"
        position="top-right"
        fitViewOptions={FIT}
        onZoomIn={() => (moved.current = true)}
        onZoomOut={() => (moved.current = true)}
        onFitView={() => (moved.current = false)}
      />
    </ReactFlow>
  );
}

// How large each title is drawn, before it is: one line as wide as its words, or two at the widest
function measure(titles: string[]): Record<string, Box> {
  const style = getComputedStyle(document.documentElement);
  const size = (name: string) => parseFloat(style.getPropertyValue(name));
  const pen = document.createElement('canvas').getContext('2d')!;
  pen.font = style.getPropertyValue('--type-label');
  const most = size('--w-node');
  const sides = 2 * (size('--sp-3') + size('--bw'));
  const line = size('--fs-xs') * 1.2;
  const ends = 2 * (size('--sp-1') + size('--bw'));
  return Object.fromEntries(
    titles.map((title) => {
      const w = Math.ceil(pen.measureText(title).width) + sides;
      return [title, w > most ? { w: most, h: 2 * line + ends } : { w, h: line + ends }];
    }),
  );
}

function DocDot({ data }: NodeProps<DocNode>) {
  return (
    <div
      className="wiki-dot"
      data-missing={data.missing || undefined}
      data-bare={!data.titled || undefined}
      data-light={data.light}
      title={data.title}
      aria-label={t('memory.docNode', { title: data.title })}
    >
      <Handle type="target" position={Position.Top} className="wiki-dot-end" />
      {data.titled && <span>{data.title}</span>}
      <Handle type="source" position={Position.Top} className="wiki-dot-end" />
    </div>
  );
}
const NODE_TYPES = { doc: DocDot };
