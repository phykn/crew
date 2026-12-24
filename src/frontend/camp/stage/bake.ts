import { CanvasSource, Texture } from 'pixi.js';

export type Rect = { x: number; y: number; w: number; h: number };
type Paint = (ctx: CanvasRenderingContext2D) => void;
// A pass over the finished canvas, in its own device pixels
type Finish = (ctx: CanvasRenderingContext2D, w: number, h: number) => void;

function canvasOf(w: number, h: number) {
  return Object.assign(document.createElement('canvas'), {
    width: Math.max(1, Math.ceil(w)),
    height: Math.max(1, Math.ceil(h)),
  });
}

export function textureOf(canvas: HTMLCanvasElement | OffscreenCanvas, resolution = 1, nearest = false) {
  // Made at resolution 1 and only then given its own: Pixi works out canvas size / resolution * resolution, and when that
  // rounds a pixel short it resizes the canvas, which wipes it, so a piece vanished and left only its shadow
  const source = new CanvasSource({ resource: canvas, resolution: 1, scaleMode: nearest ? 'nearest' : 'linear' });
  source.resolution = resolution;
  return new Texture({ source });
}

// What 2D calls paint over an area of the world, as a texture of res device pixels per world pixel
export function bake(area: Rect, res: number, paint: Paint, finish?: Finish) {
  const c = canvasOf(area.w * res, area.h * res),
    // A finishing pass reads the picture back, which is slow from the graphics card
    ctx = c.getContext('2d', { willReadFrequently: !!finish })!;
  ctx.setTransform(res, 0, 0, res, -area.x * res, -area.y * res);
  paint(ctx);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  finish?.(ctx, c.width, c.height);
  return textureOf(c, res);
}

// The smallest box that holds every covered pixel, found by looking inward from each edge; null when nothing is painted
export function boundsOf(pixels: Uint32Array, w: number, h: number) {
  const row = (y: number) => {
    for (let i = y * w; i < (y + 1) * w; i++) if (pixels[i]) return true;
    return false;
  };
  let t = 0,
    b = h - 1;
  while (t < h && !row(t)) t++;
  if (t === h) return null;
  while (!row(b)) b--;
  const column = (x: number) => {
    for (let y = t; y <= b; y++) if (pixels[y * w + x]) return true;
    return false;
  };
  let l = 0,
    r = w - 1;
  while (!column(l)) l++;
  while (!column(r)) r--;
  return { l, t, r, b };
}

let probe: CanvasRenderingContext2D | null = null;
// The part of a roomy area a painting really covers, tried on one canvas every piece shares
export function tightArea(room: Rect, paint: Paint): Rect | null {
  probe ??= canvasOf(room.w, room.h).getContext('2d', { willReadFrequently: true })!;
  const { canvas } = probe;
  // Setting a canvas's size clears it, its transform included
  canvas.width = room.w;
  canvas.height = room.h;
  probe.translate(-room.x, -room.y);
  paint(probe);
  const found = boundsOf(new Uint32Array(probe.getImageData(0, 0, room.w, room.h).data.buffer), room.w, room.h);
  if (!found) return null;
  const { l, t, r, b } = found;
  // A pixel of margin keeps the soft edges that the probe's coarser pixels rounded away
  return { x: room.x + l - 1, y: room.y + t - 1, w: r - l + 3, h: b - t + 3 };
}
