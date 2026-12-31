import { COLOR as C } from '../palette.js';
import { FIRE } from '../layout.js';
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

// What the fire does to the ground is left to the light map
const word = (hex) => {
  const n = parseInt(hex.slice(1), 16);
  return ((255 << 24) | ((n & 255) << 16) | (n & 0xff00) | (n >> 16)) >>> 0;
};
const [GRASS, GRASS_LIGHT, GRASS_DARK, BLADE, DIRT, DIRT_LIGHT, DIRT_DARK, PEBBLE] = [
  C.grass,
  C.grassLight,
  C.grassDark,
  C.blade,
  C.dirt,
  C.dirtLight,
  C.dirtDark,
  C.pebble,
].map(word);
const PETALS = [C.petal, C.petalGold, C.petalRose, C.petalBlue].map(word);

// How far inside trodden earth a point lies, in tiles: the round the crew sits on by the fire, and the ways worn from
// it to the well, the tents, and out at the front
const WAYS = [45, 172, 236, 262].map((deg) => (deg * Math.PI) / 180);
const trodden = (x, y) => {
  const dx = x - FIRE.x,
    dy = y - FIRE.y,
    far = Math.hypot(dx, dy),
    ways = WAYS.map((a) => {
      const along = dx * Math.cos(a) + dy * Math.sin(a);
      return along < 0 ? -9 : 1 - Math.abs(dy * Math.cos(a) - dx * Math.sin(a)) - Math.max(0, along - 8) * 0.2;
    });
  const inside = Math.max(4.9 - far, ...ways);
  // Far out on the grass the uneven edge makes no difference, and the noise is most of the work
  return inside < -2 ? inside : inside + (patch(x, y, 5, 1.6) - 0.5) * 1.5;
};
// One grass field in broad, quiet patches of close tones, worn to earth where the crew walks
function ground(x, y, i, j) {
  const worn = trodden(x, y),
    speck = hash(i, j, 3);
  if (worn > 0) {
    if (worn < 0.22) return DIRT_DARK;
    if (speck > 0.998) return PEBBLE;
    return patch(x, y, 21, 2.2) > 0.56 ? DIRT_LIGHT : DIRT;
  }
  const tone = patch(x, y, 11, 5);
  // Blades stand here and there, thicker where the grass is lighter
  if (hash(i, j >> 1, 3) > (tone > 0.55 ? 0.992 : 0.997)) return BLADE;
  return tone > 0.55 ? GRASS_LIGHT : tone < 0.36 ? GRASS_DARK : GRASS;
}

// Flowers grow in small beds, each of one color, off the trodden earth: a bloom on its stalk,
// and now and then a second beside it
function flowers(tones, cols, rows, i0, j0) {
  const SIZE = 7;
  for (let b = Math.floor(j0 / SIZE); b <= (j0 + rows) / SIZE; b++)
    for (let a = Math.floor(i0 / SIZE); a <= (i0 + cols) / SIZE; a++) {
      const i = a * SIZE + Math.floor(hash(a * 1.7, b, 31) * SIZE),
        j = b * SIZE + Math.floor(hash(a, b * 1.3, 32) * SIZE),
        [x, y] = tileOf(i * BLOCK, j * BLOCK);
      if (patch(x, y, 41, 2.6) < 0.68 || hash(a, b, 33) < 0.4 || trodden(x, y) > -0.4) continue;
      const petal = PETALS[Math.floor(noise(x / 4, y / 4, 51) * 3.99)];
      for (const [di, dj, tone] of [
        [0, 0, petal],
        [0, 1, BLADE],
        ...(hash(a, b, 34) > 0.6
          ? [
              [2, 1, petal],
              [2, 2, BLADE],
            ]
          : []),
      ]) {
        const [u, v] = [i + di - i0, j + dj - j0];
        if (u >= 0 && v >= 0 && u < cols && v < rows) tones[v * cols + u] = tone;
      }
    }
}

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
      // Counted from the world's corner, so the same speck stays put on every resize
      tones[j * cols + i] = ground(tx, ty, i + x / BLOCK, j + y / BLOCK);
    }
  flowers(tones, cols, rows, x / BLOCK, y / BLOCK);
  ctx.putImageData(img, 0, 0);
  return { canvas, x, y, w: cols * BLOCK, h: rows * BLOCK };
}
