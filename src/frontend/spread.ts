export type Box = { w: number; h: number };
export type Spots = Record<string, { x: number; y: number }>;
type Edge = { from: string; to: string };

// How far linked documents settle from each other
const GAP = 90;
// Room round every title, so the lines between them show
const ROOM = 14;
const STEPS = 200;

// Where each document stands, by its middle: linked ones near each other, and groups with no link between them side by
// side, in the shape of the frame, so the whole graph shows as large as it can
export function spread(boxes: Record<string, Box>, edges: Edge[], frame: Box): Spots {
  const groups = connected(Object.keys(boxes), edges).sort((a, b) => b.length - a.length);
  if (!groups.length) return {};
  const [main, ...rest] = groups.map((ids) => ({ ids, at: force(ids, edges) }));
  if (!rest.length) return settle(main, boxes, frame).at;
  const small = rest.map((g) => settle(g, boxes, frame));
  const within = (w: number, h: number) =>
    settle(main, boxes, { w: Math.max(w, frame.w / 3), h: Math.max(h, frame.h / 3) });
  const row = rows(small, frame.w);
  const under = rows([within(frame.w, frame.h - row.h - ROOM), row], 0);
  const column = rows(small, frame.w / 2);
  const beside = rows([within(frame.w - column.w - ROOM, frame.h), column], Infinity);
  // The smaller groups stand under the largest, which keeps its shape best, unless the whole shows larger with them beside it
  const scale = (r: Box) => Math.min(1, frame.w / r.w, frame.h / r.h);
  return (scale(beside) > scale(under) * 1.15 ? beside : under).at;
}

// The titles that can stand at this zoom, the first ones first: none over another, nor over another document's dot
export function legible(ids: string[], at: Spots, boxes: Record<string, Box>, zoom: number) {
  const shown = new Set<string>();
  const apart = (a: string, b: string, w: number, h: number) =>
    Math.abs(at[a].x - at[b].x) * zoom >= w || Math.abs(at[a].y - at[b].y) * zoom >= h;
  for (const id of ids) {
    const box = boxes[id];
    const clear = ids.every(
      (other) =>
        other === id ||
        (shown.has(other)
          ? apart(id, other, (box.w + boxes[other].w) / 2, (box.h + boxes[other].h) / 2)
          : apart(id, other, box.w / 2 + DOT, box.h / 2 + DOT)),
    );
    if (clear) shown.add(id);
  }
  return shown;
}
// How near a title may come to the middle of a dot
const DOT = 3;

function connected(ids: string[], edges: Edge[]) {
  const next = new Map<string, string[]>(ids.map((id) => [id, []]));
  for (const e of edges) {
    next.get(e.from)?.push(e.to);
    next.get(e.to)?.push(e.from);
  }
  const seen = new Set<string>();
  return ids.flatMap((id) => {
    if (seen.has(id)) return [];
    const group = [id];
    seen.add(id);
    for (const one of group)
      for (const to of next.get(one)!) {
        if (seen.has(to)) continue;
        seen.add(to);
        group.push(to);
      }
    return [group];
  });
}

type Group = Box & { at: Spots };

// Lays groups in rows no wider than this, each row and each group in it centered
function rows(groups: Group[], width: number): Group {
  const lines: { groups: Group[]; w: number; h: number }[] = [];
  for (const g of groups) {
    const line = lines.at(-1);
    if (line && line.w + ROOM + g.w <= width) {
      line.groups.push(g);
      line.w += ROOM + g.w;
      line.h = Math.max(line.h, g.h);
    } else lines.push({ groups: [g], w: g.w, h: g.h });
  }
  const w = Math.max(...lines.map((l) => l.w));
  const at: Spots = {};
  let y = 0;
  for (const line of lines) {
    let x = (w - line.w) / 2;
    for (const g of line.groups) {
      for (const [id, p] of Object.entries(g.at)) at[id] = { x: x + p.x, y: y + (line.h - g.h) / 2 + p.y };
      x += g.w + ROOM;
    }
    y += line.h + ROOM;
  }
  return { at, w, h: y - ROOM };
}

// One group as the force layout left it, drawn to the frame's shape, then parted where titles met, in the frame
// as it is or, with too many for it, in the least larger one that holds them
function settle({ ids, at: free }: { ids: string[]; at: Spots }, boxes: Record<string, Box>, frame: Box): Group {
  const size = bounds(ids, free, boxes);
  const shape = Math.sqrt(frame.w / frame.h / (size.w / size.h));
  const wide = Math.min(2, Math.max(0.5, shape));
  const area = ids.reduce((sum, id) => sum + (boxes[id].w + ROOM) * (boxes[id].h + ROOM), 0);
  for (let grow = Math.max(1, Math.sqrt(area / (frame.w * frame.h))); ; grow *= 1.05) {
    const room = { w: frame.w * grow, h: frame.h * grow };
    const fit = Math.min(1, room.w / (size.w * wide), room.h / (size.h / wide));
    const x = (size.left + size.w / 2) * wide * fit;
    const y = ((size.top + size.h / 2) / wide) * fit;
    const at = Object.fromEntries(
      ids.map((id) => [id, { x: free[id].x * wide * fit - x, y: (free[id].y / wide) * fit - y }]),
    );
    if (!part(ids, at, boxes, room)) continue;
    const { left, top, w, h } = bounds(ids, at, boxes);
    for (const id of ids) at[id] = { x: at[id].x - left, y: at[id].y - top };
    return { at, w, h };
  }
}

function bounds(ids: string[], at: Spots, boxes: Record<string, Box>) {
  const left = Math.min(...ids.map((id) => at[id].x - boxes[id].w / 2));
  const top = Math.min(...ids.map((id) => at[id].y - boxes[id].h / 2));
  const right = Math.max(...ids.map((id) => at[id].x + boxes[id].w / 2));
  const bottom = Math.max(...ids.map((id) => at[id].y + boxes[id].h / 2));
  return { left, top, w: right - left, h: bottom - top };
}

// Linked documents pull together and every pair pushes apart
function force(ids: string[], all: Edge[]): Spots {
  const edges = all.filter((e) => ids.includes(e.from));
  const at: Spots = {};
  // Start on a circle, so the result is the same every time it is drawn
  ids.forEach((id, i) => {
    const a = (2 * Math.PI * i) / ids.length;
    at[id] = { x: Math.cos(a) * GAP * 2, y: Math.sin(a) * GAP * 2 };
  });
  for (let step = 0; step < STEPS; step++) {
    const move: Spots = Object.fromEntries(ids.map((id) => [id, { x: 0, y: 0 }]));
    for (const a of ids)
      for (const b of ids) {
        if (a === b) continue;
        const dx = at[a].x - at[b].x;
        const dy = at[a].y - at[b].y;
        const push = GAP ** 2 / Math.max(1, dx * dx + dy * dy);
        move[a].x += dx * push;
        move[a].y += dy * push;
      }
    for (const e of edges) {
      const dx = at[e.to].x - at[e.from].x;
      const dy = at[e.to].y - at[e.from].y;
      const pull = Math.hypot(dx, dy) / GAP;
      move[e.from].x += dx * pull;
      move[e.from].y += dy * pull;
      move[e.to].x -= dx * pull;
      move[e.to].y -= dy * pull;
    }
    // Each step moves less, so the layout settles instead of shaking
    const limit = GAP * (1 - step / STEPS);
    for (const id of ids) {
      const d = Math.max(1, Math.hypot(move[id].x, move[id].y));
      at[id].x += (move[id].x / d) * Math.min(d, limit);
      at[id].y += (move[id].y / d) * Math.min(d, limit);
    }
  }
  return at;
}

// Titles left close enough to cover each other move apart, none past the frame's edge; false when they do not all find
// room in it. Titles are wide and low, so always taking the shorter way would pile them up top to bottom; every other
// pass sends them sideways instead
function part(ids: string[], at: Spots, boxes: Record<string, Box>, frame: Box) {
  const all = ids.map((id) => ({ p: at[id], w: boxes[id].w / 2, h: boxes[id].h / 2 }));
  for (let pass = 0; pass < 150; pass++) {
    let met = false;
    for (let i = 0; i < all.length; i++)
      for (let j = i + 1; j < all.length; j++) {
        const [a, b] = [all[i], all[j]];
        const x = a.w + b.w + ROOM - Math.abs(a.p.x - b.p.x);
        const y = a.h + b.h + ROOM - Math.abs(a.p.y - b.p.y);
        if (x <= 0.5 || y <= 0.5) continue;
        met = true;
        const axis = x < y * (pass % 2 ? 1 : 4) ? 'x' : 'y';
        const by = (Math.min(x, y) / 2) * (a.p[axis] < b.p[axis] ? -1 : 1);
        a.p[axis] += by;
        b.p[axis] -= by;
      }
    if (!met) return true;
    for (const { p, w, h } of all) {
      const [x, y] = [Math.max(0, frame.w / 2 - w), Math.max(0, frame.h / 2 - h)];
      p.x = Math.min(x, Math.max(-x, p.x));
      p.y = Math.min(y, Math.max(-y, p.y));
    }
  }
  return false;
}
