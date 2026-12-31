import { type Application, Ticker } from 'pixi.js';
import { CAMP, iso } from '../projection.js';
import { forgetPeople } from '../art/figures.js';
import type { createWalkers } from '../walkers.js';
import type { Rect } from './tags';
import { forgetGradients, type Box } from './light';
import { createLoop } from './loop';
import { forgetPainted } from './painter';
import { forgetFigures } from './people';
import { forgetWards } from './wards';
import { createScene } from './scene';

export type Walkers = ReturnType<typeof createWalkers>;

// Pixi's own housekeeping loop would ask for every frame of the display; the camp's loop runs it instead
Ticker.system.autoStart = false;
Ticker.system.stop();

// Whether the user asked their system for less motion, which they may change while the camp is open
export const calm = matchMedia('(prefers-reduced-motion: reduce)');
// The flames' moment held while the user asks for less motion
const HELD = 1000;

// How the camp fits a place of this size: whole, in its middle
function fitBox(w: number, h: number): Box {
  const scale = Math.max(0.4, Math.min(w / CAMP.w, h / CAMP.h));
  return {
    w,
    h,
    scale,
    ox: (w - CAMP.w * scale) / 2 - CAMP.x * scale,
    oy: (h - CAMP.h * scale) / 2 - CAMP.y * scale,
    dpr: devicePixelRatio,
  };
}

// The camp in its place on the page: follows its size, the legend over its corner, the graphics card's restarts, and
// the user's wish for less motion, and draws as often as what moves needs
export function createStage(app: Application, el: HTMLElement, walkers: Walkers) {
  let box = fitBox(el.clientWidth || 1, el.clientHeight || 1),
    scene = createScene(app.renderer),
    keepOut: Rect[] = [],
    least = 0,
    pace = 0,
    // Where the pointer is over the camp, and who stands under it
    pointer: { x: number; y: number } | null = null,
    hovered: string | null = null;
  app.stage.addChild(scene.root);
  // What shows of the camp, in camp units
  const showing = (): Rect => ({
    l: -box.ox / box.scale,
    r: (box.w - box.ox) / box.scale,
    t: -box.oy / box.scale,
    b: (box.h - box.oy) / box.scale,
  });
  let view = showing();

  function draw(now: number) {
    app.ticker.update(now);
    Ticker.system.update(now);
    return pace;
  }
  const tick = (ticker: Ticker) => {
    const now = performance.now();
    walkers.tick(now, Math.min(0.1, ticker.deltaMS / 1000));
    point();
    pace = Math.max(
      least,
      scene.draw(
        walkers.people,
        { now, fire: calm.matches ? HELD : now, still: calm.matches, view, hovered, keepOut },
        walkers.mood,
      ),
    );
  };
  app.ticker.add(tick);

  // Who is drawn at a point of the page
  const at = (clientX: number, clientY: number): string | null => {
    const r = el.getBoundingClientRect();
    return walkers.at((clientX - r.left - box.ox) / box.scale, (clientY - r.top - box.oy) / box.scale);
  };
  // Read as the camp moves too, since people walk under a pointer that stays still
  function point() {
    const now = pointer && at(pointer.x, pointer.y);
    if (now === hovered) return;
    hovered = now;
    el.style.cursor = hovered ? 'pointer' : '';
  }
  const move = (e: PointerEvent) => {
    const was = hovered;
    pointer = { x: e.clientX, y: e.clientY };
    point();
    if (hovered !== was) loop.wake();
  };
  const gone = () => {
    pointer = null;
    loop.wake();
  };
  el.addEventListener('pointermove', move);
  el.addEventListener('pointerleave', gone);

  // Tags keep out from under the legend, which floats over the camp's corner
  let legend: Element | null = null;
  function readLegend() {
    const l = legend?.getBoundingClientRect(),
      r = el.getBoundingClientRect(),
      x = (v: number) => (v - r.left - box.ox) / box.scale,
      y = (v: number) => (v - r.top - box.oy) / box.scale;
    keepOut = l ? [{ l: x(l.left), r: x(l.right), t: y(l.top), b: y(l.bottom) }] : [];
    walkers.cover(keepOut);
  }
  function fit() {
    // A place folded away keeps the camp as it was
    if (!el.clientWidth || !el.clientHeight) return;
    box = fitBox(el.clientWidth, el.clientHeight);
    app.renderer.resize(box.w, box.h);
    view = showing();
    walkers.fitView({ x: view.l, y: view.t, w: view.r - view.l, h: view.b - view.t });
    scene.fit(box);
    readLegend();
    // A resized canvas is blank, so it is drawn before the page shows it
    draw(performance.now());
  }
  const sizes = new ResizeObserver((entries) => {
    if (entries.some((e) => e.target === el)) return fit();
    readLegend();
    loop.wake();
  });
  const findLegend = () => {
    const now = el.parentElement!.querySelector('.legend');
    if (now === legend) return;
    if (legend) sizes.unobserve(legend);
    legend = now;
    if (legend) sizes.observe(legend);
    readLegend();
  };
  const parts = new MutationObserver(findLegend);
  const loop = createLoop(draw);
  fit();
  sizes.observe(el);
  parts.observe(el.parentElement!, { childList: true });
  findLegend();

  // The graphics card came back empty, and took the pictures painted for it along, so all of it is painted again
  const restored = () => {
    const shown = scene.shade.visible;
    app.stage.removeChild(scene.root);
    scene.destroy();
    forgetPainted();
    forgetPeople();
    forgetFigures();
    forgetGradients();
    forgetWards();
    scene = createScene(app.renderer);
    scene.shade.visible = shown;
    app.stage.addChild(scene.root);
    fit();
  };
  const { canvas } = app;
  canvas.addEventListener('webglcontextrestored', restored);

  const settle = () => {
    walkers.rest(calm.matches);
    loop.wake();
  };
  // It may have changed since the crew was told, before anyone listened
  walkers.rest(calm.matches);
  calm.addEventListener('change', settle);

  const screen = (x: number, y: number, z = 0) => {
    const f = iso(x, y, z),
      r = el.getBoundingClientRect();
    return { x: r.left + f.x * box.scale + box.ox, y: r.top + f.y * box.scale + box.oy };
  };
  // The canvas has no DOM to query, so window tests and the film read and steer the camp from here
  (window as unknown as { camp: unknown }).camp = Object.assign(
    (key: string) => {
      const p = walkers.people.get(key);
      return p ? { name: p.room.name, state: p.state, ended: p.room.ended?.scene, ...screen(p.x, p.y, 20) } : null;
    },
    {
      // Where a spot on the ground shows
      screen,
      // The shadows switched off and on, so a test can see what they darken
      shadows(on: boolean) {
        scene.shade.visible = on;
        draw(performance.now());
      },
      // Never fewer frames a second than this, for the film
      hold(rate: number) {
        least = rate;
        loop.wake();
      },
    },
  );

  return {
    wake: loop.wake,
    at,
    destroy() {
      loop.stop();
      app.ticker.remove(tick);
      sizes.disconnect();
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerleave', gone);
      el.style.cursor = '';
      parts.disconnect();
      calm.removeEventListener('change', settle);
      canvas.removeEventListener('webglcontextrestored', restored);
      scene.destroy();
    },
  };
}
