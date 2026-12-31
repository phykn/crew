import { Container, type Renderer, Sprite, type Texture } from 'pixi.js';
import { FIRE, PROPS, RUGS, TORCHES, WILDS } from '../layout.js';
import { iso } from '../projection.js';
import { depthOf } from '../figure.js';
import { FONT } from '../palette.js';
import { drawProp } from '../art/props.js';
import { paintGrass } from '../art/ground.js';
import { grain, rim } from '../art/finish.js';
import { bake, type Rect as Area, textureOf, tightArea } from './bake';
import { createLight, textures, type Box, type Caster } from './light';
import { createFlames, createNight, TORCH_CASTERS } from './effects';
import { Ward } from './wards';
import { createLabels, type Moment } from './labels';
import { PersonView, sizePeople, type Person } from './people';
import { ask, painted, type Prop } from './painter';
import { PACE } from './loop';

// Each piece gets texture in its surfaces, light on its top edges, and less light near the ground, where the sky is hidden
function finish(seed: number) {
  return (ctx: CanvasRenderingContext2D, w: number, h: number) => {
    const img = ctx.getImageData(0, 0, w, h);
    rim(grain(img.data, seed), w, h);
    ctx.putImageData(img, 0, 0);
    const g = ctx.createLinearGradient(0, h * 0.55, 0, h);
    g.addColorStop(0, 'rgba(0, 0, 0, 0)');
    g.addColorStop(1, 'rgba(0, 0, 0, 0.22)');
    ctx.globalCompositeOperation = 'source-atop';
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    ctx.globalCompositeOperation = 'source-over';
  };
}

// The hearth and the rugs lie on the ground, under every shadow, and take no finish
const LOW: Prop[] = [{ ...FIRE, kind: 'hearth' }, ...RUGS.map((r) => ({ ...r, kind: 'rug' }))];
const STANDING: Prop[] = [...PROPS, ...TORCHES.map((t) => ({ ...t, kind: 'torch' })), ...WILDS];
// Every prop is tried once with nothing to draw on, to learn what blocks the light, and where
const CASTERS = (() => {
  const probe = { casters: [] as Caster[] };
  for (const d of STANDING) drawProp(probe, d);
  return [...probe.casters, ...TORCH_CASTERS];
})();

// While the window's edge is dragged the camp only stretches; it is painted at its new size once that rests, in ms
const REST = 200;
// How long baking may hold up one frame, in ms
const BAKING = 8;
// Grass is painted this far past the edge of what shows, in camp units, so a drag seldom needs more
const MARGIN = 60;

// A tag made before its font is there would keep the letters of another
let lettered = false;
void document.fonts.load(`12px ${FONT.base}`).finally(() => (lettered = true));

// How the last task ended, said once by the fire: it flares on a report and sinks on a failure, then comes back
export type Mood = { kind: 'report' | 'failed'; at: number } | null;
const FLARE = 2500,
  SINK = 4000;
// How tall the fire stands against its usual self
export function swell(mood: Mood, now: number) {
  const ms = mood ? now - mood.at : Infinity;
  if (mood?.kind === 'report') return ms < FLARE ? 1 + 0.6 * Math.min(1, ms / 150) * Math.pow(1 - ms / FLARE, 1.5) : 1;
  // Down in a quarter of a second, low for a while, and back up over the last one
  return ms < SINK ? 1 - 0.5 * Math.min(1, ms / 250, (SINK - ms) / 1000) : 1;
}

// One prop on the stage; `res` is the scale its picture was baked at, and null until there is one
type Piece = { d: Prop; seed: number | null; sprite: Sprite; area: Area | null; res: number | null; shows: boolean };

// The whole camp at whatever size it is shown: what never moves is baked and kept, and what moves is updated each frame
export function createScene(renderer: Renderer) {
  const root = new Container(),
    world = new Container(),
    top = new Container(),
    low = new Container(),
    items = new Container(),
    grass = new Sprite();
  items.sortableChildren = true;
  const light = createLight(renderer, CASTERS),
    flames = createFlames(items),
    night = createNight(light.haze, textures().glow);
  world.addChild(grass, low, light.shade, items);
  top.addChild(light.haze);
  root.addChild(world, light.over, top);

  const pieceOf = (d: Prop, seed: number | null): Piece => {
    const sprite = new Sprite();
    sprite.zIndex = depthOf(d);
    sprite.visible = false;
    (seed === null ? low : items).addChild(sprite);
    return { d, seed, sprite, area: null, res: null, shows: false };
  };
  const near = ({ d }: Piece) => Math.hypot(d.x - FIRE.x, d.y - FIRE.y);
  // Nearest the fire first, where the eye is
  const pieces = [...LOW.map((d) => pieceOf(d, null)), ...STANDING.map((d, i) => pieceOf(d, i + 1))].sort(
    (a, b) => near(a) - near(b),
  );

  let box: Box = { w: 1, h: 1, scale: 1, ox: 0, oy: 0, dpr: 1 },
    res = 1,
    level = 1,
    // When the size last changed, and the size the tags were made for
    fitted = -Infinity,
    labels: ReturnType<typeof createLabels> | null = null,
    labelRes = 0,
    field: Area | null = null;

  const swap = (s: Sprite, t: Texture) => {
    const old = s.texture;
    s.texture = t;
    // An empty sprite shows Pixi's shared empty texture, which is not ours to destroy
    if (s.visible) old.destroy(true);
    s.visible = true;
  };

  function bakePiece(p: Piece) {
    const paint = (ctx: CanvasRenderingContext2D) => drawProp(ctx, p.d),
      c = iso(p.d.x + (p.d.w || 0) / 2, p.d.y + (p.d.h || 0) / 2);
    p.area ??= tightArea({ x: c.x - 160, y: c.y - 220, w: 320, h: 300 }, paint)!;
    swap(p.sprite, bake(p.area, res, paint, p.seed === null ? undefined : finish(p.seed)));
    p.sprite.position.set(p.area.x, p.area.y);
    p.res = res;
    flames.light(p.d);
  }

  // Bakes what is missing, and what was baked for another size once the size rests, and says whether anything is left
  function work() {
    const start = performance.now(),
      resting = start - fitted > REST;
    let left = !resting;
    for (const p of pieces) {
      if (!p.shows || p.res === res || (p.res !== null && !resting)) continue;
      if (!painted(p.d, level)) ask(p.d, level);
      else if (performance.now() - start < BAKING) {
        bakePiece(p);
        continue;
      }
      left = true;
    }
    if (lettered && labelRes !== res && (resting || !labels)) {
      labels?.destroy();
      labels = createLabels(top, box);
      labelRes = res;
    }
    return left;
  }

  const views = new Map<Person, PersonView>();
  return {
    root,
    shade: light.shade,
    fit(b: Box) {
      box = b;
      res = b.scale * b.dpr;
      sizePeople(res);
      level = Math.min(4, Math.ceil(res - 0.05));
      fitted = performance.now();
      for (const c of [world, top]) {
        c.position.set(b.ox, b.oy);
        c.scale.set(b.scale);
      }
      light.fit(b);
      const view = { x: -b.ox / b.scale, y: -b.oy / b.scale, w: b.w / b.scale, h: b.h / b.scale };
      if (
        !field ||
        view.x < field.x ||
        view.y < field.y ||
        view.x + view.w > field.x + field.w ||
        view.y + view.h > field.y + field.h
      ) {
        const { canvas, ...area } = paintGrass({
          x: view.x - MARGIN,
          y: view.y - MARGIN,
          w: view.w + 2 * MARGIN,
          h: view.h + 2 * MARGIN,
        });
        swap(grass, textureOf(canvas, 1, true));
        grass.position.set(area.x, area.y);
        grass.setSize(area.w, area.h);
        field = area;
      }
      for (const p of pieces) {
        // A piece counts while any of it can show: crowns rise up to 70px above the base
        const at = iso(p.d.x, p.d.y);
        p.shows = at.x > view.x - 40 && at.x < view.x + view.w + 40 && at.y > view.y && at.y < view.y + view.h + 70;
      }
    },
    // Draws everyone and everything that moves, and says how many frames a second that needs
    draw(people: Map<string, Person>, at: Moment, mood: Mood) {
      const left = work(),
        here = new Set(people.values());
      const fire = swell(mood, at.now);
      let pace = left ? PACE.brisk : fire === 1 ? PACE.calm : PACE.stroll;
      for (const p of here) {
        if (!views.has(p)) views.set(p, new PersonView(items, new Ward(p.room.role, p.room.color)));
        const v = views.get(p)!;
        v.draw(p, at.now, at.fire, at.still);
        if (v.ward.changing) pace = PACE.brisk;
        if (p.moving) pace = Math.max(pace, p.fast ? PACE.brisk : PACE.stroll);
      }
      for (const [p, v] of views)
        if (!here.has(p)) {
          v.destroy();
          views.delete(p);
        }
      flames.draw(at.fire, fire);
      night.draw(at.fire);
      light.draw(at.fire, here, fire);
      return !labels || labels.draw(here, at) ? PACE.brisk : pace;
    },
    destroy() {
      views.forEach((v) => v.destroy());
      labels?.destroy();
      light.destroy();
      for (const s of [grass, ...pieces.map((p) => p.sprite)]) if (s.visible) s.texture.destroy(true);
      root.destroy({ children: true });
    },
  };
}
