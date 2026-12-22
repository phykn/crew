import { useMemo } from 'react';
import { ReactFlow, Background, Controls, Handle, Position, type Edge, type Node, type NodeProps } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import type { call } from '../api';
import { Empty } from '../ui/Empty';
import { t } from '../lang';
import { spread } from '../spread';

export type Graph = Awaited<ReturnType<typeof call<'wiki.graph'>>>;
type DocNode = Node<{ title: string; missing: boolean }, 'doc'>;

// The library's corner link is left out of a canvas the user works in
export const HIDE_MARK = { hideAttribution: true };

// The wiki as a graph: each document a dot, each [[link]] a line; a dashed dot is a topic linked to but not written
export function WikiGraph({ graph, onOpen }: { graph: Graph; onOpen: (title: string) => void }) {
  const nodes = useMemo<DocNode[]>(() => {
    const at = spread(
      graph.nodes.map((n) => n.title),
      graph.edges,
      parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--w-node')),
    );
    return graph.nodes.map((n) => ({
      id: n.title,
      type: 'doc',
      position: at[n.title],
      data: { title: n.title, missing: n.missing },
    }));
  }, [graph]);
  const edges: Edge[] = graph.edges.map((e) => ({ id: `${e.from}->${e.to}`, source: e.from, target: e.to }));

  if (!graph.nodes.length) return <Empty>{t('memory.noDocs')}</Empty>;
  return (
    <div className="wiki-graph" aria-label={t('memory.graphLabel')}>
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={NODE_TYPES}
        // A click and the Enter key both select, and a selected document opens
        onNodesChange={(changes) => {
          for (const c of changes) if (c.type === 'select' && c.selected) onOpen(c.id);
        }}
        nodesDraggable={false}
        nodesConnectable={false}
        defaultEdgeOptions={{ type: 'straight' }}
        colorMode="light"
        proOptions={HIDE_MARK}
        fitView
        fitViewOptions={{ maxZoom: 1, padding: 0.2 }}
      >
        <Background />
        <Controls showInteractive={false} orientation="horizontal" position="top-right" />
      </ReactFlow>
    </div>
  );
}

function DocDot({ data }: NodeProps<DocNode>) {
  return (
    <div
      className="wiki-dot"
      data-missing={data.missing || undefined}
      aria-label={t('memory.docNode', { title: data.title })}
    >
      <Handle type="target" position={Position.Top} className="wiki-dot-end" />
      {data.title}
      <Handle type="source" position={Position.Top} className="wiki-dot-end" />
    </div>
  );
}
const NODE_TYPES = { doc: DocDot };
