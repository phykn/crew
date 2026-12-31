import { Container, Matrix, type Renderer, RenderTexture, Sprite, Texture } from 'pixi.js';
import { FIRE, GARLANDS, GLOWCAPS, LANTERNS, TORCHES, TORCH_TOP } from '../layout.js';
import { iso, TH, TW } from '../projection.js';
import { BIG, FIGURE, isCasting } from '../figure.js';
import { textureOf } from './bake';

export type Caster = { x: number; y: number; r: number; h: number };
type Person = {
  x: number;
  y: number;
  state: string | null;
  path: unknown[];
  sitting?: boolean;
  room: { color: string };
};
export type Box = { w: number; h: number; scale: number; ox: number; oy: number; dpr: number };

// A pool of light lies on the ground, so it is flattened like the ground; a round one reads as a spotlight
const SQUASH = 0.62;
export type Light = { x: number; y: number; z: number; reach: number; rgb: number; blocks: boolean };
const LIGHTS: Light[] = [
  { ...FIRE, z: 14, reach: 430, rgb: 0xffc482, blocks: true },
  ...TORCHES.map((t: { x: number; y: number }) => ({ ...t, z: TORCH_TOP, reach: 170, rgb: 0xffaa64, blocks: true })),
  ...LANTERNS.map((l: { x: number; y: number }) => ({ ...l, z: 13, reach: 100, rgb: 0xffb069, blocks: false })),
  ...GLOWCAPS.map((g: { x: number; y: number }) => ({ ...g, z: 6, reach: 76, rgb: 0x48c8c0, blocks: false })),
  // A string of bulbs together lights the ground under it
  ...GARLANDS.map((g: { mid: { x: number; y: number } }) => ({
    ...g.mid,
    z: 40,
    reach: 130,
    rgb: 0xc88c58,
    blocks: false,
  })),
];
// A person blocks light like a post as tall as their sprite is drawn
const PERSON = { r: 0.3, h: BIG * FIGURE.h };

// Burning light sways a little, each flame on its own beat; random changes every frame made the screen flash
export const flicker = (now: number, i: number) =>
  1 + 0.05 * Math.sin(now / 470 + i * 1.9) + 0.025 * Math.sin(now / 190 + i * 0.7);

// Light thins out with distance, like a real flame: bright close by, then a long fade with no edge to see
const falloff = (x: number) => Math.max(0, (1 / (1 + 12 * x * x) - 1 / 13) / (1 - 1 / 13));

// White gradients made once; tinted and stretched, they become every pool, glow, and shadow
function radial(stops: [number, number][], size = 256) {
  const c = Object.assign(document.createElement('canvas'), { width: size, height: size }),
    d = c.getContext('2d')!,
    g = d.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  for (const [at, a] of stops) g.addColorStop(at, `rgba(255, 255, 255, ${a})`);
  d.fillStyle = g;
  d.fillRect(0, 0, size, size);
  return textureOf(c);
}
// Made again after the graphics card lost everything
export const forgetGradients = () => (made = null);
let made: { pool: Texture; glow: Texture; blot: Map<number, Texture> } | null = null;
export function textures() {
  made ??= {
    pool: radial([...Array(17)].map((_, i) => [i / 16, falloff(i / 16)] as [number, number])),
    glow: radial([
      [0, 1],
      [1, 0],
    ]),
    blot: new Map(),
  };
  return made;
}

// An oval that keeps its darkness out to core, a fraction of its radius, then fades to nothing at its edge
export function blotTexture(core: number) {
  const t = textures();
  if (!t.blot.has(core))
    t.blot.set(
      core,
      radial([
        [0, 1],
        [core, 0.8],
        [1, 0],
      ]),
    );
  return t.blot.get(core)!;
}

// Right at the light, such as the stones round the fire, nothing stands between it and the ground; past its reach there
// is no light to block
export const inReach = (light: { x: number; y: number; reach: number }, c: { x: number; y: number }) => {
  const d = Math.hypot(c.x - light.x, c.y - light.y);
  return d >= 0.6 && d <= light.reach / TW;
};

// The floor's diamond, a turn on it, and the blot's size there, in one: no shadow needs containers of its own
const flat = new Matrix();

// One cast shadow: a soft blot lying flat on the ground, pointing away from its light
class Cast {
  blot = new Sprite(blotTexture(0.35));
  constructor(
    readonly light: Light,
    layer: Container,
  ) {
    this.blot.anchor.set(0.5);
    this.blot.tint = 0x000000;
    layer.addChild(this.blot);
  }
  // Longer the farther the caster stands and the lower the light burns, darkest at the caster's feet; sway turns it
  place(x: number, y: number, { r, h }: { r: number; h: number }, sway: number) {
    const { light, blot } = this;
    blot.visible = inReach(light, { x, y });
    if (!blot.visible) return;
    const dx = x - light.x,
      dy = y - light.y,
      length = Math.min(4, Math.max(0.5, (Math.hypot(dx, dy) * h) / (light.z * 1.8))) * (1 + sway),
      base = iso(x, y),
      lit = iso(light.x, light.y),
      turn = Math.atan2(dy, dx) + sway,
      cos = Math.cos(turn),
      sin = Math.sin(turn),
      long = (length * 1.2) / blot.texture.width,
      wide = (r * 2.6) / blot.texture.height,
      [w, d] = [TW / 2, TH / 2];
    flat.set(
      w * (cos - sin) * long,
      d * (cos + sin) * long,
      -w * (sin + cos) * wide,
      d * (cos - sin) * wide,
      base.x + w * (cos - sin) * length * 0.45,
      base.y + d * (cos + sin) * length * 0.45,
    );
    blot.setFromMatrix(flat);
    // As dark as the light is strong where it falls
    blot.alpha = 0.9 * falloff(Math.hypot(base.x - lit.x, (base.y - lit.y) / SQUASH) / light.reach);
  }
}

// What the night leaves lit with no fire at all
const NIGHT = 'rgb(72, 80, 128)';
// Still shadows sway slowly, so they are placed again no more often than this, in ms
const SWAY = 60;

// The light over the scene, and the shadows under everything that stands in it, in camp units until `fit` says how large
// the camp is shown
export function createLight(renderer: Renderer, casters: Caster[]) {
  const t = textures(),
    // Light and shade are soft, so half the screen's resolution looks the same and costs far less
    half = () => RenderTexture.create({ width: 1, height: 1, dynamic: true }),
    // Shadows lie on the ground before anything stands on it, so they go under the pieces and never across them
    casts = new Container(),
    shadeMap = half(),
    shade = new Sprite(shadeMap),
    // The night everywhere, each light added on top; the scene is multiplied by it
    pools = new Container(),
    lightMap = half(),
    over = new Sprite(lightMap);
  over.blendMode = 'multiply';

  const blocking = LIGHTS.flatMap((light, i) => (light.blocks ? [{ light, i }] : []));
  const still = blocking.flatMap(({ light }, i) =>
    casters.filter((c) => inReach(light, c)).map((c) => ({ c, i, cast: new Cast(light, casts) })),
  );
  let placed = -Infinity;

  const pool = (rgb: number, x: number, y: number, w: number, alpha = 1) => {
    const s = new Sprite(t.pool);
    s.anchor.set(0.5);
    s.position.set(x, y);
    s.width = w;
    s.height = w * SQUASH;
    s.tint = rgb;
    s.alpha = alpha;
    s.blendMode = 'add';
    pools.addChild(s);
    return s;
  };
  const steady = LIGHTS.map((l) => {
    const p = iso(l.x, l.y);
    return pool(l.rgb, p.x, p.y, l.reach * 2);
  });
  // Each person's shadows, one a light, and the light they bring along
  const own = new Map<Person, { casts: Cast[]; self: Sprite; spell: Sprite }>();
  const arrive = (p: Person) => {
    const o = {
      casts: blocking.map(({ light }) => new Cast(light, casts)),
      // A faint light of their own keeps everyone findable at the dark edge of the camp; a ward lights the ground in
      // its caster's color
      self: pool(0x787896, 0, 0, 96, 0.35),
      spell: pool(0xffffff, 0, 0, 230),
    };
    own.set(p, o);
    return o;
  };

  // The warm haze of each flame, added after the scene so it glows instead of only tinting
  const haze = new Container();
  const glows = [
    ...TORCHES.map((tc: { x: number; y: number }, i: number) => ({
      p: iso(tc.x, tc.y, 30),
      r: 70,
      rgb: 0xff963c,
      a: 0.12,
      i: i + 1,
    })),
    { p: iso(FIRE.x, FIRE.y, 6), r: 120, rgb: 0xff8c32, a: 0.2, i: 0 },
  ].map((g) => {
    const s = new Sprite(t.glow);
    s.anchor.set(0.5);
    s.position.set(g.p.x, g.p.y);
    s.width = s.height = g.r * 2;
    s.tint = g.rgb;
    s.blendMode = 'add';
    haze.addChild(s);
    return { s, ...g };
  });

  return {
    shade,
    over,
    haze,
    fit(box: Box) {
      for (const map of [shadeMap, lightMap]) map.resize(box.w, box.h, box.dpr * 0.5);
      for (const c of [casts, pools]) {
        c.position.set(box.ox, box.oy);
        c.scale.set(box.scale);
      }
      // The shade lies in the scene, which is moved and scaled to the box already
      shade.position.set(-box.ox / box.scale, -box.oy / box.scale);
      shade.scale.set(1 / box.scale);
    },
    draw(now: number, people: Set<Person>, swell: number) {
      const sways = blocking.map(({ i }) => (flicker(now, i) - 1) * 0.6);
      if (Math.abs(now - placed) >= SWAY) {
        placed = now;
        for (const { c, i, cast } of still) cast.place(c.x, c.y, c, sways[i]);
      }
      for (const p of people) {
        const o = own.get(p) ?? arrive(p),
          f = iso(p.x, p.y);
        o.casts.forEach((c, i) => c.place(p.x, p.y, PERSON, sways[i]));
        o.self.position.set(f.x, f.y - 18);
        const waiting = p.state === 'waiting';
        o.spell.visible = waiting || isCasting(p);
        o.spell.tint = waiting ? 0xffc060 : p.room.color;
        o.spell.position.set(f.x, f.y);
        o.spell.alpha = 0.62 + 0.05 * Math.sin(now / 1200);
      }
      // Someone who left takes their shadows and light with them
      for (const [p, o] of own)
        if (!people.has(p)) {
          for (const s of [...o.casts.map((c) => c.blot), o.self, o.spell]) s.destroy();
          own.delete(p);
        }
      steady.forEach((s, i) => (s.alpha = Math.min(1, flicker(now, i))));
      glows.forEach((g) => (g.s.alpha = g.a * flicker(now, g.i)));
      // The fire is the first light; its pool is as strong as it gets already, so a flare reaches farther instead
      steady[0].alpha *= Math.min(1, 0.5 + swell / 2);
      steady[0].width = LIGHTS[0].reach * 2 * (1 + (swell - 1) * 0.25);
      steady[0].height = steady[0].width * SQUASH;
      glows.at(-1)!.s.alpha *= swell;
      if (shade.visible) renderer.render({ container: casts, target: shadeMap, clear: true, clearColor: [0, 0, 0, 0] });
      renderer.render({ container: pools, target: lightMap, clear: true, clearColor: NIGHT });
    },
    destroy() {
      for (const c of [casts, pools]) c.destroy({ children: true });
      for (const map of [shadeMap, lightMap]) map.destroy(true);
    },
  };
}
