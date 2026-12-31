import { expect, test } from 'vitest';
import { placeTags, type Rect, type Tag } from '../../src/frontend/camp/stage/tags';

const VIEW = { l: 0, r: 500, t: 0, b: 320 };
// Someone whose head is at a place, with a tag this wide
const person = (key: string, x: number, top: number, w: number, more: Partial<Tag<string>> = {}): Tag<string> => ({
  key,
  x,
  head: top - 4,
  w,
  h: 18,
  face: { l: x - 8, r: x + 8, t: top, b: top + 14 },
  status: false,
  gives: true,
  depth: top,
  ...more,
});
const status = { status: true, gives: false };
const meets = (a: Rect, b: Rect) => a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b;

test('a status has the place over its own head before a name in front of it', () => {
  const placed = placeTags([person('near', 200, 150, 40), person('far', 210, 140, 100, status)], VIEW, []);
  expect(placed.get('far')).toMatchObject({ b: 136 });
  expect(meets(placed.get('far')!, { l: 192, r: 208, t: 150, b: 164 })).toBe(false);
});

test('beside another, a status moves to the side of its head rather than up, and covers no face and no tag', () => {
  const people = [
    person('a', 200, 150, 100, status),
    person('b', 235, 152, 100, status),
    person('c', 268, 149, 100, status),
  ];
  const placed = placeTags(people, VIEW, []);
  const boxes = [...placed.values()];
  expect(boxes).toHaveLength(3);
  for (const [i, a] of boxes.entries()) for (const b of boxes.slice(i + 1)) expect(meets(a, b)).toBe(false);
  for (const p of people) for (const [key, box] of placed) if (key !== p.key) expect(meets(box, p.face)).toBe(false);
  // Its nearest head is its owner's
  for (const p of people.slice(0, 2)) {
    const box = placed.get(p.key)!;
    expect(box.l).toBeLessThanOrEqual(p.x + 10);
    expect(box.r).toBeGreaterThanOrEqual(p.x - 10);
  }
});

test('names give way instead of stacking, but the one pointed at always shows, and first', () => {
  const crowd = [
    person('a', 200, 150, 60),
    person('b', 206, 148, 60),
    person('c', 212, 146, 60),
    person('d', 206, 144, 60),
  ];
  expect(placeTags(crowd, VIEW, []).size).toBeLessThan(4);
  const pointed = placeTags([...crowd.slice(0, 3), { ...crowd[3], first: true, gives: false }], VIEW, []);
  expect(pointed.has('d')).toBe(true);
});

test('a tag stays in sight and out from under the legend', () => {
  const legend = { l: 0, r: 120, t: 0, b: 160 };
  const placed = placeTags([person('edge', 498, 100, 90, status), person('under', 90, 150, 90, status)], VIEW, [
    legend,
  ]);
  expect(placed.get('edge')!.r).toBeLessThanOrEqual(VIEW.r);
  expect(meets(placed.get('under')!, legend)).toBe(false);
  expect(placed.get('under')!.t).toBeGreaterThanOrEqual(0);
});

test('a tag keeps to the side it stood on while that is free, rather than hopping back with each step of a neighbour', () => {
  const alone = (spot?: number) => placeTags([person('a', 200, 150, 100, { ...status, spot })], VIEW, []).get('a')!;
  expect(alone().spot).toBe(0);
  expect(alone(1).spot).toBe(1);
});

test('a tag stands beside its own head rather than over someone who stands behind, and stays there', () => {
  const near = person('near', 200, 150, 90, status),
    bodies = [{ key: 'behind', l: 191, r: 209, t: 100, b: 148, head: { l: 191, r: 209, t: 96, b: 124 } }];
  const first = placeTags([near], VIEW, [], bodies).get('near')!;
  expect(meets(first, bodies[0])).toBe(false);
  expect(placeTags([{ ...near, spot: first.spot }], VIEW, [], bodies).get('near')!.spot).toBe(first.spot);
});

test('a tag never lies on the head of someone standing still, who may have no tag of their own', () => {
  const head = { l: 150, r: 260, t: 120, b: 165 },
    box = placeTags([person('near', 200, 150, 90, status)], VIEW, [], [{ key: 'behind', ...head, b: 190, head }]).get(
      'near',
    )!;
  expect(meets(box, head)).toBe(false);
});
