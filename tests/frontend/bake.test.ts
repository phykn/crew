import { expect, test } from 'vitest';
import { boundsOf, textureOf } from '../../src/frontend/camp/stage/bake';

test('a baked canvas keeps its size, so its painting is never wiped, at any camp scale', () => {
  // Pixi resizing a canvas clears it; a stand-in canvas shows whether it was resized
  const shrunk: string[] = [];
  for (let res = 0.5; res < 4; res += 0.0137)
    for (let w = 1; w < 300; w += 7) {
      const canvas = { width: w, height: w + 3 } as unknown as HTMLCanvasElement;
      const t = textureOf(canvas, res);
      if (canvas.width !== w || canvas.height !== w + 3) shrunk.push(`${w}@${res}`);
      expect(t.width).toBeCloseTo(w / res, 6);
    }
  expect(shrunk).toEqual([]);
});

test('the box round a painting is as tight as its covered pixels, and an empty one has none', () => {
  const box = (...at: [number, number][]) => {
    const pixels = new Uint32Array(7 * 5);
    for (const [x, y] of at) pixels[y * 7 + x] = 0x01000000;
    return boundsOf(pixels, 7, 5);
  };
  expect(box()).toBeNull();
  expect(box([3, 2])).toEqual({ l: 3, t: 2, r: 3, b: 2 });
  expect(box([0, 4], [6, 1])).toEqual({ l: 0, t: 1, r: 6, b: 4 });
  // A lone pixel in the middle rows still widens it
  expect(box([2, 0], [5, 2], [1, 3], [2, 4])).toEqual({ l: 1, t: 0, r: 5, b: 4 });
});
