import { COLOR as C } from '../palette.js';
import { TW, TH, iso } from '../projection.js';

// Ground is painted in blocks of this many world pixels, so every edge on it steps like the pixel art over it
const BLOCK = 2;

// Smooth noise from 0 to 1 over the ground, the same for the same point on every resize and reload
const hash = (x, y, seed) => {
  const v = Math.sin(x * 127.1 + y * 311.7 + seed * 74.7) * 43758.5453;
  return v - Math.floor(v);
};
function noise(x, y, seed) {
  const ix = Math.floor(x),
    iy = Math.floor(y),
    fx = x - ix,
    fy = y - iy,
    sx = fx * fx * (3 - 2 * fx),
    sy = fy * fy * (3 - 2 * fy);
  const top = hash(ix, iy, seed) + (hash(ix + 1, iy, seed) - hash(ix, iy, seed)) * sx,
    low = hash(ix, iy + 1, seed) + (hash(ix + 1, iy + 1, seed) - hash(ix, iy + 1, seed)) * sx;
  return top + (low - top) * sy;
}
// Two scales together: broad patches with a little unevenness along their edges
const patch = (x, y, seed, size) =>
  noise(x / size, y / size, seed) * 0.75 + noise((x * 3) / size, (y * 3) / size, seed + 9) * 0.25;

// The ground point (in tiles) under a world pixel
const origin = iso(0, 0);
const tileOf = (sx, sy) => {
  const a = (sx - origin.x) / (TW / 2),
    b = (sy - origin.y) / (TH / 2);
  return [(a + b) / 2, (b - a) / 2];
};

// What the ground is at a point: one grass field in broad, quiet patches of two close tones; what the fire does to it
// is left to the light map
const word = (hex) => {
  const n = parseInt(hex.slice(1), 16);
  return ((255 << 24) | ((n & 255) << 16) | (n & 0xff00) | (n >> 16)) >>> 0;
};
const [GRASS, GRASS_LIGHT] = [C.grass, C.grassLight].map(word);

// The grass under an area of the world, one pixel a block, with the area the picture covers; it is stretched when it is
// drawn, since blocks filled one by one at a fractional scale leave seams
export function paintGrass(view) {
  const x = Math.floor(view.x / BLOCK) * BLOCK,
    y = Math.floor(view.y / BLOCK) * BLOCK,
    cols = Math.ceil((view.x + view.w - x) / BLOCK),
    rows = Math.ceil((view.y + view.h - y) / BLOCK),
    canvas = new OffscreenCanvas(cols, rows),
    ctx = canvas.getContext('2d', { willReadFrequently: true }),
    img = ctx.createImageData(cols, rows),
    tones = new Uint32Array(img.data.buffer);
  for (let j = 0; j < rows; j++)
    for (let i = 0; i < cols; i++) {
      const [tx, ty] = tileOf(x + (i + 0.5) * BLOCK, y + (j + 0.5) * BLOCK);
      tones[j * cols + i] = patch(tx, ty, 11, 5) > 0.55 ? GRASS_LIGHT : GRASS;
    }
  ctx.putImageData(img, 0, 0);
  return { canvas, x, y, w: cols * BLOCK, h: rows * BLOCK };
}
