import { iso } from './projection.js';

// A standing person is this many world pixels tall, before the camp's scale
export const FIGURE = { h: 26 };
// Drawn a little larger than the props would make them, so faces and poses read at the camp's size
export const BIG = 2;
// A person's picture has this many rows from crown to soles standing, and as many fewer sitting on the ground
const STANDING = 52,
  LOWER = 6;
// Each of its pixels is one unit of the scene, the same as the flames' and the ground's own grid, but for a little more
// or less, so that it covers whole screen pixels and every one of them is as large as the next
export let PIXEL = (FIGURE.h * BIG) / STANDING;
// `res` is how many screen pixels a scene unit takes; a camp too small for that is drawn blended instead
export function fitPixel(res) {
  const unit = (FIGURE.h * BIG) / STANDING,
    whole = Math.max(1, Math.round(res * unit)) / res;
  PIXEL = res > 0 && Math.abs(whole / unit - 1) < 0.34 ? whole : unit;
}
// A sitter is drawn this much lower, to put the body, not the knees, over the middle of the rug
export const SEAT = 4;
export const headTop = (p) => iso(p.x, p.y).y + (p.sitting ? SEAT - (STANDING - LOWER) * PIXEL : -STANDING * PIXEL);

// A worker casts wherever they stand once they stop walking
export const isCasting = (p) => p.state === 'working' && !p.path.length && !p.sitting;

// A piece is painted by the middle of its footprint, so a long log sorts against people by their centre
export const depthOf = (d) => d.x + (d.w || 0) / 2 + d.y + (d.h || 0) / 2;
