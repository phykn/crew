import { useRef } from 'react';
import './Splitter.css';

const STEP = 2;
const MOVES: Record<string, number> = { ArrowLeft: -STEP, ArrowUp: -STEP, ArrowRight: STEP, ArrowDown: STEP };

// The bar between two panes: dragged, moved with the arrow keys, and put back with a double click
export function Splitter({
  label,
  value,
  min,
  max,
  stacked,
  onChange,
  onDone,
  onReset,
}: {
  label: string;
  // The first pane's share of the two, in percent
  value: number;
  min: number;
  max: number;
  // One pane over the other instead of beside it
  stacked?: boolean;
  onChange: (value: number) => void;
  // Let go, or moved by a key: the value worth keeping
  onDone: (value: number) => void;
  onReset: () => void;
}) {
  const last = useRef(value);
  // Where on the bar the pointer took hold, so the bar does not jump under it
  const grip = useRef(0);
  const move = (to: number) => {
    last.current = Math.min(max, Math.max(min, to));
    onChange(last.current);
  };
  return (
    <div
      role="separator"
      tabIndex={0}
      className="ui-splitter"
      title={label}
      aria-label={label}
      aria-orientation={stacked ? 'horizontal' : 'vertical'}
      aria-valuenow={Math.round(value)}
      aria-valuemin={Math.round(min)}
      aria-valuemax={Math.round(max)}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        const bar = e.currentTarget.getBoundingClientRect();
        grip.current = stacked ? e.clientY - bar.top : e.clientX - bar.left;
        last.current = value;
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
        const both = e.currentTarget.parentElement!.getBoundingClientRect();
        const at = stacked
          ? (e.clientY - grip.current - both.top) / both.height
          : (e.clientX - grip.current - both.left) / both.width;
        move(at * 100);
      }}
      onLostPointerCapture={() => last.current !== value && onDone(last.current)}
      onDoubleClick={onReset}
      onKeyDown={(e) => {
        const by = MOVES[e.key];
        if (!by) return;
        e.preventDefault();
        move(value + by);
        onDone(last.current);
      }}
    />
  );
}
