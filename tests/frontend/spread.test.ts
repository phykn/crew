import { expect, it } from 'vitest';
import { spread, TALL } from '../../src/frontend/spread';

const GAP = 160;

it('no document of the graph covers another, however closely they are linked', () => {
  for (const count of [2, 8, 25]) {
    const ids = Array.from({ length: count }, (_, i) => `doc ${i}`);
    // Every document links to the next three, and all to the first
    const edges = ids.flatMap((from, i) => [1, 2, 3].map((n) => ({ from, to: ids[(i + n) % count] })));
    const at = spread(ids, [...edges, ...ids.slice(1).map((from) => ({ from, to: ids[0] }))], GAP);
    for (const [i, a] of ids.entries())
      for (const b of ids.slice(i + 1)) {
        const apart = Math.abs(at[a].x - at[b].x) >= GAP || Math.abs(at[a].y - at[b].y) >= GAP * TALL - 1;
        expect(apart, `${a} and ${b} of ${count}`).toBe(true);
      }
  }
});
