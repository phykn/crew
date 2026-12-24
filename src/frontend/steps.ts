import type { Step } from '../backend/domain/workflow';

// Every step that ends before this one starts, nearest first
export function stepsBefore(id: string, steps: Step[]): string[] {
  const seen: string[] = [];
  const queue = [...(steps.find((s) => s.id === id)?.after ?? [])];
  for (let at = queue.shift(); at; at = queue.shift()) {
    if (seen.includes(at)) continue;
    seen.push(at);
    queue.push(...(steps.find((s) => s.id === at)?.after ?? []));
  }
  return seen;
}

// Whether to can start after from without the steps going round in a circle
export const canFollow = (from: string, to: string, steps: Step[]) =>
  from !== to && !stepsBefore(from, steps).includes(to);

// Where a check sends the work back to: the nearest step before it that makes something rather than checks it
export const reworkOf = (id: string, steps: Step[]) =>
  stepsBefore(id, steps).find((at) => steps.some((s) => s.id === at && !s.verdict));

// Step ids are lowercase letters and underscores, so a new one is step_a, step_b, ...
export function nextId(steps: Step[]) {
  for (let n = 0; ; n++) {
    let id = 'step_';
    for (let k = n; ; k = Math.floor(k / 26) - 1) {
      id += String.fromCharCode(97 + (k % 26));
      if (k < 26) break;
    }
    if (!steps.some((s) => s.id === id)) return id;
  }
}

export type Box = { x: number; y: number; width: number; height: number };

// Below the box, or beside whatever already stands there
export function freeBelow(at: Box, boxes: Box[], gap: { x: number; y: number }) {
  const spot = { ...at, y: at.y + at.height + gap.y };
  const hit = (b: Box) =>
    b.x < spot.x + spot.width && spot.x < b.x + b.width && b.y < spot.y + spot.height && spot.y < b.y + b.height;
  for (let b = boxes.find(hit); b; b = boxes.find(hit)) spot.x = b.x + b.width + gap.x;
  return { x: spot.x, y: spot.y };
}

// How far to move the flow along one axis: centred when all of it fits, else with center in the middle and no more empty
// room at either end than the gap
export function shift(room: number, gap: number, zoom: number, from: number, length: number, center: number) {
  if (length * zoom <= room - 2 * gap) return (room - length * zoom) / 2 - from * zoom;
  return Math.min(gap - from * zoom, Math.max(room - gap - (from + length) * zoom, room / 2 - center * zoom));
}
