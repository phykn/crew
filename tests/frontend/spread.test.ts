import { expect, it } from 'vitest';
import { type Box, legible, spread } from '../../src/frontend/spread';

// The canvas in the panel's usual width, and the names a title takes from short to a full two lines
const FRAME = { w: 480, h: 600 };
const box = (i: number) => ({ w: 60 + ((i * 37) % 90), h: i % 5 === 4 ? 40 : 26 });
const boxesOf = (ids: string[]) => Object.fromEntries(ids.map((id, i) => [id, box(i)]));
const docs = (count: number) => Array.from({ length: count }, (_, i) => `doc ${i}`);

// A wiki as it grows: most documents link to two others, every ninth to none, and a few pairs only to each other
const links = (ids: string[]) =>
  ids.flatMap((from, i) => {
    if (i % 9 === 8) return [];
    if (i % 12 >= 10) return ids[i + 1] ? [{ from, to: ids[i + 1] }] : [];
    return [ids[(i * 7 + 3) % ids.length], ids[(i * 3 + 1) % ids.length]]
      .filter((to) => to !== from)
      .map((to) => ({ from, to }));
  });

function size(at: ReturnType<typeof spread>, boxes: Record<string, Box>) {
  const ids = Object.keys(at);
  const span = (axis: 'x' | 'y', side: 'w' | 'h') =>
    Math.max(...ids.map((id) => at[id][axis] + boxes[id][side] / 2)) -
    Math.min(...ids.map((id) => at[id][axis] - boxes[id][side] / 2));
  return { w: span('x', 'w'), h: span('y', 'h') };
}

it('no document of the graph covers another, however closely they are linked', () => {
  for (const count of [2, 8, 25]) {
    const ids = docs(count);
    const boxes = boxesOf(ids);
    // Every document links to the next three, and all to the first
    const edges = ids.flatMap((from, i) => [1, 2, 3].map((n) => ({ from, to: ids[(i + n) % count] })));
    const at = spread(boxes, [...edges, ...ids.slice(1).map((from) => ({ from, to: ids[0] }))], FRAME);
    for (const [i, a] of ids.entries())
      for (const b of ids.slice(i + 1)) {
        const apart =
          Math.abs(at[a].x - at[b].x) >= (boxes[a].w + boxes[b].w) / 2 ||
          Math.abs(at[a].y - at[b].y) >= (boxes[a].h + boxes[b].h) / 2;
        expect(apart, `${a} and ${b} of ${count}`).toBe(true);
      }
  }
});

it('the whole graph shows in its frame, with groups that share no link kept close', () => {
  for (const [count, least] of [
    [1, 1],
    [5, 1],
    [25, 0.75],
    [60, 0.5],
  ]) {
    const boxes = boxesOf(docs(count));
    const whole = size(spread(boxes, links(docs(count)), FRAME), boxes);
    expect(Math.min(FRAME.w / whole.w, FRAME.h / whole.h), `${count} documents`).toBeGreaterThanOrEqual(least);
  }
});

it('zoomed out, only the titles that have room show, the first ones first, and none over another document', () => {
  const ids = ['a', 'b', 'c'];
  const boxes = Object.fromEntries(ids.map((id) => [id, { w: 80, h: 26 }]));
  const at = { a: { x: 0, y: 0 }, b: { x: 100, y: 0 }, c: { x: 200, y: 0 } };
  expect([...legible(ids, at, boxes, 1)]).toEqual(['a', 'b', 'c']);
  expect([...legible(ids, at, boxes, 0.7)]).toEqual(['a', 'c']);
  expect([...legible(ids, at, boxes, 0.2)]).toEqual([]);
});
