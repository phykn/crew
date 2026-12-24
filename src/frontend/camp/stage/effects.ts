import { Container, Graphics, GraphicsContext, Sprite, Texture } from 'pixi.js';
import { FIRE, TORCHES, TORCH_TOP } from '../layout.js';
import { iso } from '../projection.js';
import { COLOR as C } from '../palette.js';

const hex = (c: string) => parseInt(c.slice(1), 16);
const TAU = Math.PI * 2;
// The same number for the same spark and round, so each spark's flight differs from the last without random flashing
const hash = (k: number, round: number) => {
  const v = Math.sin(k * 127.1 + round * 311.7) * 43758.5453;
  return v - Math.floor(v);
};
// Every effect is drawn in whole scene units, so its edges step like the props' pixels
const px = (g: Graphics | GraphicsContext, x: number, y: number, w: number, h: number, color: string, alpha = 1) =>
  g.rect(Math.round(x), Math.round(y), w, h).fill({ color: hex(color), alpha });

// A thin pole still stands in the firelight, so it casts a long thin shadow
export const TORCH_CASTERS = TORCHES.map((t: { x: number; y: number }) => ({
  x: t.x,
  y: t.y,
  r: 6 / 32,
  h: TORCH_TOP,
}));

// Four broad tongues, each two pixels wide at its top and stepping down two rows a column so a notch parts it from the
// next, each rising and falling on its own slow beat, so the tallest wanders across the fire
const TONGUES = [
  { c: -4.5, h: 7, rate: 520, phase: 0 },
  { c: -1.5, h: 11, rate: 460, phase: 2.1 },
  { c: 1.5, h: 9, rate: 560, phase: 4.2 },
  { c: 4.5, h: 7.5, rate: 420, phase: 1.3 },
];
const HALF = 7;
const CORE = [1, 2, 3, 2, 1];

// Each column's height, kept between frames; the key it returns changes only when a column or the core steps
const heights = new Int8Array(HALF * 2 + 1);
function fireHeights(now: number, swell: number) {
  for (let x = -HALF; x <= HALF; x++) {
    let h = 2;
    for (const t of TONGUES) {
      const top = t.h * swell + 2 * Math.sin(now / t.rate + t.phase);
      h = Math.max(h, top - 2 * (Math.abs(x - t.c) - 0.5));
    }
    heights[x + HALF] = Math.floor(h);
  }
  return heights.join() + (Math.sin(now / 520) > 0.3 ? '+' : '');
}

function drawFire(g: Graphics, x0: number, base: number, now: number) {
  const at = (x: number) => (Math.abs(x) <= HALF ? heights[x + HALF] : 0);
  for (let x = -HALF; x <= HALF; x++) {
    const h = at(x),
      edge = Math.abs(x) === HALF;
    // The bottom row is a pixel narrower each side, so the fire sits on the hearth rather than on a ruler
    px(g, x0 + x, base - h, 1, edge ? h - 1 : h, C.flameDeep);
    if (Math.abs(x) >= HALF - 1) px(g, x0 + x, base - (edge ? 3 : 2), 1, 2, C.flameDark);
  }
  for (let x = -HALF + 1; x <= HALF - 1; x++) {
    const inner = Math.min(at(x - 1), at(x), at(x + 1)) - 3;
    if (inner > 0) px(g, x0 + x, base - 1 - inner, 1, inner, C.flame);
  }
  const lift = Math.sin(now / 520) > 0.3 ? 1 : 0;
  CORE.forEach((h, i) => {
    const x = i - 2,
      tall = Math.min(h + (x === 0 ? lift : 0), Math.min(at(x - 1), at(x), at(x + 1)) - 1);
    if (tall > 0) px(g, x0 + x, base - tall, 1, tall, C.flameCore);
  });
}

// A torch flame's height and lean in whole pixels, so it is redrawn only when one steps
const torchShape = (now: number, i: number) => ({
  h: 8 + Math.round(1.5 * Math.sin(now / 420 + i * 1.3)),
  lean: Math.max(-1, Math.min(1, Math.round(1.4 * Math.sin(now / 660 + i * 2.1)))),
});

// A teardrop on the cup: narrow at its root, widest low down, stepping in to a tip; only its top third leans, by one
// pixel, so the outline never breaks into ledges
function drawTorch(g: Graphics, x0: number, root: number, { h, lean }: { h: number; lean: number }) {
  for (let r = 0; r < h; r++) {
    const outer = r < 1 ? 2 : r < 4 ? 3 : r < 6 ? 2 : r < h - 1 ? 1 : 0,
      inner = r < h - 3 ? outer - 1 : -1,
      core = [1, 1, 0][r] ?? -1,
      x = x0 + (r >= (h * 2) / 3 ? lean : 0),
      y = root - 1 - r;
    px(g, x - outer, y, outer * 2 + 1, 1, C.flameDeep);
    if (inner >= 0) px(g, x - inner, y, inner * 2 + 1, 1, C.flame);
    if (core >= 0 && core <= inner) px(g, x - core, y, core * 2 + 1, 1, C.flameCore);
  }
}

// An ember shrinks and cools through four stages: pale, amber, orange, and a faint deep orange
const EMBER = [
  { w: 2, h: 2, color: C.flameCore, alpha: 1, until: 0.15 },
  { w: 2, h: 2, color: C.flame, alpha: 1, until: 0.45 },
  { w: 1, h: 2, color: C.flameDeep, alpha: 0.9, until: 0.75 },
  { w: 1, h: 1, color: C.flameDark, alpha: 0.55, until: 1 },
];

function drawSparks(g: Graphics, x0: number, y0: number, now: number, count: number) {
  for (let k = 0; k < count; k++) {
    const life = 1400 + hash(k, 0) * 800,
      clock = now + k * 911,
      round = Math.floor(clock / life),
      t = (clock % life) / life,
      drift = (hash(k, round) - 0.5) * 16,
      rise = 26 + hash(k, round + 0.5) * 20,
      e = EMBER.find((s) => t < s.until) ?? EMBER[3];
    px(g, x0 + drift * t + Math.sin(t * 3 + k), y0 - t * rise, e.w, e.h, e.color, e.alpha);
  }
}

// One wisp of two-row blocks whose bend travels upward, fading with height in slow bands, so puffs seem to part at the top
const BLOCKS = 20;

function drawSmoke(g: Graphics, x0: number, root: number, now: number) {
  const lean = 2 * Math.sin(now / 6000);
  for (let j = 0; j < BLOCKS; j++) {
    const s = j / (BLOCKS - 1),
      w = 2 + Math.floor(s * 2.5),
      off = (1 + 3 * s) * Math.sin(s * 5.5 - now / 900) + lean * s,
      band = 0.55 + 0.45 * Math.max(0, Math.sin(s * 9 - now / 650)),
      alpha = 0.42 * Math.pow(1 - s, 1.1) * Math.min(1, (j + 1) / 3) * band;
    px(g, x0 + off - w / 2, root - 2 * j - 2, w, 2, s < 0.45 ? C.smoke : C.smokeLight, alpha);
  }
}

// The flames: each torch and the fire are redrawn as they step, sorted among the pieces by where they stand; a torch's
// flame sits just in front of its baked pole, and none burns before what it stands on is there
export function createFlames(items: Container) {
  const torches = TORCHES.map((t: { x: number; y: number }) => {
    const p = iso(t.x, t.y),
      flame = new Graphics();
    flame.zIndex = t.x + t.y + 0.01;
    flame.visible = false;
    items.addChild(flame);
    return { t, p, flame };
  });
  const fire = new Graphics(),
    sparks = new Graphics(),
    smoke = new Graphics(),
    hearth = new Container();
  hearth.zIndex = FIRE.x + FIRE.y;
  hearth.visible = false;
  hearth.addChild(smoke, fire, sparks);
  items.addChild(hearth);
  const at = iso(FIRE.x, FIRE.y),
    x0 = Math.round(at.x),
    base = Math.round(at.y - 2);

  const shown = { fire: '', torches: torches.map(() => '') };
  return {
    // What stands at a place was baked, so its flame burns from here on
    light(d: { x: number; y: number }) {
      if (d.x === FIRE.x && d.y === FIRE.y) hearth.visible = true;
      for (const { t, flame } of torches) if (d.x === t.x && d.y === t.y) flame.visible = true;
    },
    draw(now: number, swell: number) {
      torches.forEach(({ p, flame }: { p: { x: number; y: number }; flame: Graphics }, i: number) => {
        const shape = torchShape(now, i),
          key = `${shape.h},${shape.lean}`;
        if (key === shown.torches[i]) return;
        shown.torches[i] = key;
        flame.clear();
        drawTorch(flame, Math.round(p.x), Math.round(p.y - TORCH_TOP - 1), shape);
      });
      const key = fireHeights(now, swell);
      if (key !== shown.fire) {
        shown.fire = key;
        fire.clear();
        drawFire(fire, x0, base, now);
      }
      sparks.clear();
      // A flare throws three times the sparks, and a fire that sank few
      drawSparks(sparks, x0, base - 8, now, Math.round(8 * (swell > 1 ? 1 + (swell - 1) * 3.3 : swell * swell)));
      smoke.clear();
      drawSmoke(smoke, x0, base - 11, now);
    },
  };
}

// A stepped one-pixel ellipse round the origin, as rows of touching pixels, so a ring is a few dozen pieces, not hundreds
function drawRing(g: GraphicsContext, rx: number, ry: number) {
  const rows = new Map<number, Set<number>>();
  for (let a = 0; a < TAU; a += 1 / (rx * 3)) {
    const y = Math.round(Math.sin(a) * ry);
    if (!rows.has(y)) rows.set(y, new Set());
    rows.get(y)!.add(Math.round(Math.cos(a) * rx));
  }
  for (const [y, xs] of rows) {
    const sorted = [...xs].sort((a, b) => a - b);
    for (let i = 0, from = 0; i < sorted.length; i++)
      if (sorted[i + 1] !== sorted[i] + 1) {
        g.rect(sorted[from], y, sorted[i] - sorted[from] + 1, 1);
        from = i + 1;
      }
  }
  g.fill(0xffffff);
}

// Rays stand at the ring's sides, where they read as rising rather than crossing the caster
const RAYS = [3.0, 3.55, -0.25, 0.25];
const GLINTS = 5;

// Eight nodes turning on the gold ring, rays that rise and fade at its sides, and glints that drift up
function drawTurning(g: GraphicsContext, now: number) {
  for (let k = 0; k < 8; k++) {
    const a = (k * TAU) / 8 + now / 2400,
      x = Math.round(Math.cos(a) * 15),
      y = Math.round(Math.sin(a) * 7.5);
    // A small lozenge flat on the ground, wider than tall like the ground's own diamonds
    px(g, x - 2, y, 5, 1, C.wardGold);
    px(g, x, y - 1, 1, 1, C.wardGold);
    px(g, x, y + 1, 1, 1, C.wardGold);
    px(g, x, y, 1, 1, C.wardLight);
  }
  RAYS.forEach((a, k) => {
    const x = Math.cos(a) * 16,
      y = Math.round(Math.sin(a) * 8),
      h = Math.round(4 + 6 * (0.5 + 0.5 * Math.sin(now / 600 + k * 1.9)));
    px(g, x, y - 1, 1, 1, C.wardGold, 0.9);
    // Two flat steps, the lower half brighter, rather than a fade
    for (let r = 1; r < h; r += 2) px(g, x, y - 1 - r - 1, 1, 2, C.wardLight, r < h / 2 ? 0.8 : 0.4);
  });
  for (let i = 0; i < GLINTS; i++) {
    const m = (now / 1800 + i / GLINTS) % 1,
      a = (i * TAU) / GLINTS + 0.7;
    // Fading in and out, so a glint never pops onto the ring
    px(g, Math.cos(a) * 14, Math.sin(a) * 7 - m * 14, 1, 1, C.wardLight, 0.9 * Math.sin(Math.PI * m));
  }
}

// Work is a ward cast on the ground: a teal ring round a gold one whose nodes turn slowly, and a faint ivory ring
// inside, so nothing above the head moves; each ring's size, color, and strength, outermost first
const RINGS = [
  { rx: 20, ry: 10, color: hex(C.ward), alpha: 0.85 },
  { rx: 15, ry: 7.5, color: hex(C.wardGold), alpha: 0.75 },
  { rx: 9, ry: 4.5, color: hex(C.wardLight), alpha: 0.4 },
];
// The turning parts step about 15 times a second, however often the camp is drawn
const TURN = 60;

// Every ward shares its drawings, so one more person at work costs a few placed copies and no new drawing
export function createWards() {
  const rings = RINGS.map((r) => {
    const g = new GraphicsContext();
    drawRing(g, r.rx, r.ry);
    return g;
  });
  const turning = new GraphicsContext();
  let drawn = -Infinity;
  return {
    make: () => new Ward(rings, turning),
    draw(now: number) {
      if (Math.abs(now - drawn) < TURN) return;
      drawn = now;
      turning.clear();
      drawTurning(turning, now);
    },
    destroy() {
      for (const g of [...rings, turning]) g.destroy();
    },
  };
}

// One person's ward, on whole scene units so its edges step like the props' pixels
// Someone who waits on the user stands in the same ring gone gold and still, which brightens and dims slowly
const WAIT = { color: hex(C.flame), beat: 380 };

export class Ward {
  root = new Container();
  rings: Graphics[];
  turning: Graphics;
  constructor(rings: GraphicsContext[], turning: GraphicsContext) {
    this.rings = rings.map((g) => new Graphics(g));
    this.turning = new Graphics(turning);
    this.root.addChild(...this.rings, this.turning);
    this.root.visible = false;
  }
  show(kind: 'work' | 'wait' | null, f: { x: number; y: number }, now: number) {
    this.root.visible = !!kind;
    if (!kind) return;
    this.root.position.set(Math.round(f.x), Math.round(f.y));
    this.turning.visible = kind === 'work';
    const glow = kind === 'work' ? 1 : 0.8 + 0.2 * Math.sin(now / WAIT.beat);
    this.rings.forEach((g, i) => {
      g.tint = kind === 'work' ? RINGS[i].color : WAIT.color;
      g.alpha = kind === 'work' ? RINGS[i].alpha : glow;
    });
  }
}

// Fireflies over the dark front and along the trees: where each hovers, how high, and how long it takes to come and go
const FLIES = [28, 41, 55, 68, 83, 101, 112, 168, 196, 243, 268, 312].map((deg, i) => {
  const d = 10 + hash(i, 3) * 2;
  return {
    ...iso(
      FIRE.x + d * Math.cos((deg * Math.PI) / 180),
      FIRE.y + d * Math.sin((deg * Math.PI) / 180),
      8 + hash(i, 5) * 14,
    ),
    period: 7000 + hash(i, 7) * 6000,
    phase: hash(i, 9) * TAU,
  };
});
// An owl looks out from one of these places among the pines for a few seconds, once in a stretch of about a minute
const PERCHES = [
  [238, 12.6, 58],
  [270, 12.8, 50],
  [290, 12.4, 44],
].map(([deg, d, z]) =>
  iso(FIRE.x + d * Math.cos((deg * Math.PI) / 180), FIRE.y + d * Math.sin((deg * Math.PI) / 180), z),
);
const OWL = { round: 65000, open: 4500 };

// What stirs in the dark past the fire, faint enough never to be taken for a sign of work
export function createNight(layer: Container, glow: Texture) {
  const dot = (tint: number, w: number, h: number, texture: Texture = Texture.WHITE) => {
    const s = new Sprite(texture);
    s.anchor.set(0.5);
    s.setSize(w, h);
    s.tint = tint;
    s.blendMode = 'add';
    layer.addChild(s);
    return s;
  };
  const flies = FLIES.map((f) => ({ f, halo: dot(0xb8e05a, 11, 11, glow), core: dot(0xe6ffa0, 1, 1) })),
    eyes = [-3, 3].map((x) => ({ x, eye: dot(hex(C.flame), 2, 2) }));
  return {
    draw(now: number) {
      for (const { f, halo, core } of flies) {
        const a = now / f.period + f.phase,
          x = f.x + 14 * Math.sin(a * 1.7) + 5 * Math.sin(a * 4.1),
          y = f.y + 6 * Math.sin(a * 2.3 + 1),
          lit = Math.max(0, Math.sin(a * TAU));
        for (const s of [halo, core]) {
          s.visible = lit > 0.02;
          s.position.set(s === core ? Math.round(x) : x, s === core ? Math.round(y) : y);
        }
        halo.alpha = 0.3 * lit;
        core.alpha = 0.75 * lit;
      }
      const round = Math.floor(now / OWL.round),
        ms = (now % OWL.round) - hash(round, 1) * (OWL.round - OWL.open),
        perch = PERCHES[Math.floor(hash(round, 2) * PERCHES.length)],
        // It blinks once while it looks
        open = ms > 0 && ms < OWL.open && !(ms > 2600 && ms < 2800);
      for (const { x, eye } of eyes) {
        eye.visible = open;
        eye.position.set(Math.round(perch.x + x), Math.round(perch.y));
      }
    },
  };
}
