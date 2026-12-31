import { Container, Sprite, Texture } from 'pixi.js';
import { COLOR as C } from '../palette.js';
import { textureOf } from './bake';
import { textures } from './light';

// Work is a ward cast on the ground round whoever is at it, each role's with its own signs and in its own color: a rim
// of signs, a band of script, four seals, a star, and a sign at its heart, with light standing up from it. It turns and
// unfolds as it opens and then lies still: many at once would make the camp swim if they went on moving

const TAU = Math.PI * 2;
const hash = (k: number, seed: number) => {
  const v = Math.sin(k * 127.1 + seed * 311.7) * 43758.5453;
  return v - Math.floor(v);
};
// A ward is drawn from straight above and laid flat after; this many camp units from its middle to its rim
const REACH = 33;
// Its picture's pixels to a camp unit, near the people's own
const FINE = 4;
const HALF = (REACH + 5) * FINE;

type Pen = CanvasRenderingContext2D;
type Point = [number, number];
const polar = (r: number, turn: number): Point => [Math.sin(turn * TAU) * r, -Math.cos(turn * TAU) * r];
const line = (c: Pen, points: Point[], closed = true) => {
  c.beginPath();
  points.forEach(([x, y]) => c.lineTo(x, y));
  if (closed) c.closePath();
  c.stroke();
};
const circle = (c: Pen, r: number, [x, y]: Point = [0, 0], fill = false) => {
  c.beginPath();
  c.arc(x, y, r, 0, TAU);
  if (fill) c.fill();
  else c.stroke();
};
const times = (n: number, draw: (turn: number, k: number) => void) => {
  for (let k = 0; k < n; k++) draw(k / n, k);
};
// The star that joins every `skip`th of n points
const star = (c: Pen, n: number, skip: number, r: number, from = 0) => {
  const loops = n % skip ? 1 : skip,
    size = n / loops;
  for (let l = 0; l < loops; l++)
    line(
      c,
      Array.from({ length: size }, (_, i) => polar(r, from + (l + i * skip) / n)),
    );
};
// A petal from the middle out, or between two radii
const petal = (c: Pen, turn: number, from: number, to: number, wide: number, fill = false) => {
  const mid = (from + to) / 2;
  c.beginPath();
  c.moveTo(...polar(from, turn));
  c.quadraticCurveTo(...polar(mid, turn - wide), ...polar(to, turn));
  c.quadraticCurveTo(...polar(mid, turn + wide), ...polar(from, turn));
  if (fill) c.fill();
  else c.stroke();
};
const crescent = (c: Pen, [x, y]: Point, r: number, turn: number) => {
  c.beginPath();
  c.arc(x, y, r, turn * TAU - 1.9, turn * TAU + 1.9);
  c.quadraticCurveTo(x + Math.cos(turn * TAU) * r * 0.5, y + Math.sin(turn * TAU) * r * 0.5, ...cusp(x, y, r, turn));
  c.fill();
};
const cusp = (x: number, y: number, r: number, turn: number): Point => [
  x + Math.cos(turn * TAU - 1.9) * r,
  y + Math.sin(turn * TAU - 1.9) * r,
];

// What each role's ward is drawn with: `rim` between two of its circles, `star` inside them, and `heart` in the middle
// and on the seals. Radii are in camp units, the rim's band being 21.5 to 26; the script runs outside it
type Design = { rim: (c: Pen) => void; star: (c: Pen) => void; heart: (c: Pen) => void };
const DESIGNS: Record<string, Design> = {
  // The lead's sun: rays all round, for whoever calls the others together
  interpreter: {
    rim: (c) => times(16, (t, k) => petal(c, t, 22, k % 2 ? 24.5 : 26, 0.012, true)),
    star: (c) => {
      star(c, 8, 3, 21);
      times(8, (t) => circle(c, 1.5, polar(21, t), true));
    },
    heart: (c) => times(8, (t, k) => petal(c, t, 4, k % 2 ? 8 : 11, 0.05, true)),
  },
  // The planner's night sky: the moon's phases round a five-pointed star
  conductor: {
    rim: (c) =>
      times(10, (t, k) => (k % 2 ? circle(c, 1.2, polar(23.7, t), true) : crescent(c, polar(23.7, t), 2, t * 0.5))),
    star: (c) => {
      star(c, 5, 2, 21);
      circle(c, 13.5);
      times(5, (t) => circle(c, 2, polar(21, t), true));
    },
    heart: (c) => star(c, 5, 2, 7.6, 0.1),
  },
  // The researcher's compass: a rose of the winds over marked degrees
  researcher: {
    rim: (c) => times(48, (t, k) => line(c, [polar(k % 4 ? 24 : 22, t), polar(26, t)], false)),
    star: (c) =>
      times(8, (t, k) => {
        const long = k % 2 ? 14 : 20.5;
        line(c, [polar(long, t), polar(5, t + 1 / 16), polar(0, 0), polar(5, t - 1 / 16)]);
      }),
    heart: (c) => {
      c.beginPath();
      c.lineTo(...polar(10.5, 0));
      c.lineTo(...polar(3, 0.25));
      c.lineTo(...polar(3, 0.75));
      c.fill();
      circle(c, 3.6);
    },
  },
  // The coder's gears, meshed teeth out and a hexagon in
  coder: {
    rim: (c) =>
      times(16, (t) =>
        line(c, [polar(22, t - 0.018), polar(25.6, t - 0.013), polar(25.6, t + 0.013), polar(22, t + 0.018)], false),
      ),
    star: (c) => {
      star(c, 6, 1, 20.5);
      star(c, 6, 1, 15.5, 1 / 12);
      times(6, (t) => line(c, [polar(15.5, t + 1 / 12), polar(20.5, t + 1 / 12)], false));
      times(6, (t) => circle(c, 1.7, polar(20.5, t), true));
    },
    // The brackets and slash of a line of code
    heart: (c) => {
      line(
        c,
        [
          [-5, -5],
          [-10, 0],
          [-5, 5],
        ],
        false,
      );
      line(
        c,
        [
          [5, -5],
          [10, 0],
          [5, 5],
        ],
        false,
      );
      line(
        c,
        [
          [2, -6],
          [-2, 6],
        ],
        false,
      );
    },
  },
  // The writer's vine, leaves along the rim and a flower of eight petals
  writer: {
    rim: (c) => times(18, (t, k) => petal(c, t + (k % 2 ? 0.008 : -0.008), 21.8, 25.8, k % 2 ? 0.02 : 0.014, true)),
    star: (c) => {
      times(8, (t) => petal(c, t, 4, 21, 0.09));
      times(8, (t) => circle(c, 1.2, polar(17, t + 1 / 16), true));
    },
    heart: (c) => {
      times(6, (t) => petal(c, t, 0, 9, 0.07, true));
    },
  },
  // The reviewer's eye, wide open inside a triangle
  reviewer: {
    rim: (c) =>
      times(12, (t, k) => (k % 3 ? line(c, [polar(22.4, t), polar(25, t)], false) : petal(c, t, 21.6, 26, 0.03))),
    star: (c) => {
      star(c, 9, 3, 21);
      times(9, (t) => circle(c, 1.3, polar(21, t), true));
    },
    heart: (c) => {
      c.beginPath();
      c.moveTo(-11, 0);
      c.quadraticCurveTo(0, -11, 11, 0);
      c.quadraticCurveTo(0, 11, -11, 0);
      c.stroke();
      circle(c, 3.8, [0, 0], true);
      times(5, (t) => line(c, [polar(8, (t - 0.4) * 0.4), polar(11, (t - 0.4) * 0.4)], false));
    },
  },
  // The proofreader's clover, four hearts and ruled margins
  proofreader: {
    rim: (c) => {
      circle(c, 23.7);
      times(24, (t, k) => k % 2 === 0 && circle(c, 1.1, polar(23.7, t), true));
    },
    star: (c) => {
      star(c, 4, 1, 21);
      star(c, 4, 1, 21, 1 / 8);
      times(8, (t) => circle(c, 1.5, polar(21, t), true));
    },
    heart: (c) =>
      times(4, (t) => {
        const [a, b] = [polar(9, t - 0.06), polar(9, t + 0.06)];
        c.beginPath();
        c.moveTo(0, 0);
        c.quadraticCurveTo(...polar(8, t - 0.17), ...a);
        c.quadraticCurveTo(...polar(11.5, t - 0.04), ...polar(8, t));
        c.quadraticCurveTo(...polar(11.5, t + 0.04), ...b);
        c.quadraticCurveTo(...polar(8, t + 0.17), 0, 0);
        c.fill();
      }),
  },
  // The tester's alchemy: a six-pointed star with a vessel at every point
  tester: {
    rim: (c) => times(24, (t, k) => line(c, [polar(22.2, t), polar(25.4, t + (k % 2 ? 0.02 : -0.02))], false)),
    star: (c) => {
      star(c, 6, 2, 17.4);
      times(6, (t, k) => {
        circle(c, 3, polar(18.2, t));
        circle(c, 1.2, polar(18.2, t), k % 2 === 0);
      });
    },
    heart: (c) => {
      line(
        c,
        [
          [-2, -8],
          [-2, -2],
          [-7, 7],
          [7, 7],
          [2, -2],
          [2, -8],
        ],
        true,
      );
      c.beginPath();
      for (const [x, y] of [
        [-4, 2.5],
        [-6, 6],
        [6, 6],
        [4, 2.5],
      ])
        c.lineTo(x, y);
      c.fill();
    },
  },
  // The painter's blossom, five wide petals in petals
  images: {
    rim: (c) =>
      times(20, (t, k) => {
        if (k % 2) circle(c, 0.9, polar(23.7, t), true);
        else petal(c, t, 21.8, 25.8, 0.022, true);
      }),
    star: (c) => {
      times(5, (t) => petal(c, t, 5, 21.4, 0.17));
      times(5, (t) => petal(c, t + 0.1, 5, 15, 0.1));
    },
    heart: (c) => {
      times(5, (t) => petal(c, t, 2, 9.5, 0.11, true));
    },
  },
  // The librarian's year rings, marked like a clock, with an open book
  librarian: {
    rim: (c) => times(12, (t, k) => (k % 3 ? circle(c, 1, polar(23.7, t), true) : star(c, 4, 1, 26, t))),
    star: (c) => {
      for (const [r, from, to] of [
        [19.5, 0.02, 0.44],
        [19.5, 0.52, 0.94],
        [16.5, 0.14, 0.62],
        [16.5, 0.7, 1.06],
        [13.5, 0.3, 0.82],
        [13.5, 0.9, 1.22],
      ]) {
        c.beginPath();
        c.arc(0, 0, r, from * TAU, to * TAU);
        c.stroke();
        circle(c, 1.1, [Math.cos(to * TAU) * r, Math.sin(to * TAU) * r], true);
      }
    },
    heart: (c) => {
      for (const s of [-1, 1]) {
        c.beginPath();
        c.moveTo(0, -4);
        c.quadraticCurveTo(s * 5, -7.5, s * 9.5, -5);
        c.lineTo(s * 9.5, 5);
        c.quadraticCurveTo(s * 5, 2.5, 0, 6);
        c.closePath();
        c.stroke();
        line(
          c,
          [
            [s * 2.6, -2],
            [s * 7, -2.6],
          ],
          false,
        );
        line(
          c,
          [
            [s * 2.6, 1.2],
            [s * 7, 0.6],
          ],
          false,
        );
      }
    },
  },
};

const mix = (a: string, b: string, f: number) => {
  const [p, q] = [a, b].map((h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)));
  return `rgb(${p.map((v, i) => Math.round(v + (q[i] - v) * f)).join(', ')})`;
};

// Every line is laid twice, wide and faint and then thin and bright, so it glows on the dark ground
const seedOf = (role: string) => Object.keys(DESIGNS).indexOf(role) + 2;
const kept = new Map<string, Texture>();
export function forgetWards() {
  kept.clear();
}
function picture(key: string, color: string, draw: (c: Pen) => void) {
  if (!kept.has(key)) {
    const canvas = Object.assign(document.createElement('canvas'), { width: HALF * 2, height: HALF * 2 }),
      c = canvas.getContext('2d')!;
    c.translate(HALF, HALF);
    c.scale(FINE, FINE);
    c.lineJoin = c.lineCap = 'round';
    for (const [width, alpha, white] of [
      [3.4, 0.2, 0],
      [1.7, 0.3, 0],
      [0.8, 1, 0.22],
    ]) {
      c.lineWidth = width;
      c.globalAlpha = alpha;
      c.strokeStyle = c.fillStyle = mix(color, '#ffffff', white);
      draw(c);
    }
    // Unblended, as the people on it are: on a small screen its lines come out as crisp dots rather than a haze
    kept.set(key, textureOf(canvas, 1, true));
  }
  return kept.get(key)!;
}

// The seals stand on the script's band, clear of the caster's feet and of whatever is right before them
const SEALS = [1, 3, 5, 7].map((k) => k / 8);
const SEAL = 5.2;
const byTheSeals = (turn: number) => SEALS.some((t) => Math.abs(turn - t) < 0.036);
// Script no one reads: each sign is a stem with one to three strokes, picked by the role so no two bands are alike
const script = (c: Pen, seed: number) =>
  times(40, (t, k) => {
    if (byTheSeals(t)) return;
    const pick = Math.floor(hash(k + 1, seed) * 6),
      at = (side: number, up: number) => polar(28.6 + up, t + side * 0.0052);
    line(c, [at(0, -1.2), at(0, 1.2)], false);
    if (pick % 2) line(c, [at(0, 1.2), at(1, 0.4)], false);
    if (pick % 3 === 0) line(c, [at(-1, 0), at(1, 0)], false);
    if (pick > 3) line(c, [at(0, -1.2), at(-1, -0.4)], false);
  });
// The circles that hold the bands, broken where a seal sits
const bounds = (c: Pen) => {
  circle(c, 21.4);
  for (const r of [26.4, 30.8, 32.2])
    SEALS.forEach((t) => {
      const gap = Math.asin(SEAL / r) / TAU;
      c.beginPath();
      c.arc(0, 0, r, (t + gap) * TAU, (t + 0.25 - gap) * TAU);
      c.stroke();
    });
};
const seals = (c: Pen, heart: (c: Pen) => void) =>
  SEALS.forEach((t) => {
    const [x, y] = polar(28.4, t);
    circle(c, SEAL, [x, y]);
    circle(c, SEAL - 1.3, [x, y]);
    c.save();
    c.translate(x, y);
    c.scale(0.3, 0.3);
    // Too small for a glow of its own, which would fill it in
    c.lineWidth = 2.2;
    if (c.globalAlpha === 1) heart(c);
    c.restore();
  });
// Someone who waits on the user stands in one ring of gold, the same for all, that brightens and dims slowly
const waiting = (c: Pen) => {
  circle(c, 27);
  circle(c, 25);
  circle(c, 17);
  times(12, (t) => petal(c, t, 18, 24, 0.016, true));
};
const layers = {
  rim: (role: string, color: string) =>
    picture(`${role} rim`, color, (c) => (bounds(c), DESIGNS[role].rim(c), script(c, seedOf(role)))),
  star: (role: string, color: string) => picture(`${role} star`, color, DESIGNS[role].star),
  heart: (role: string) =>
    picture(`${role} heart`, '#ffd98a', (c) => (DESIGNS[role].heart(c), seals(c, DESIGNS[role].heart))),
};
// Several often start work at once, and painting all their wards in that frame would hold it up, so each layer is
// painted ahead in a moment when nothing else is due
const ahead: (() => unknown)[] = [];
function paintAhead() {
  ahead.shift()?.();
  if (ahead.length) requestIdleCallback(paintAhead);
}
function prepare(role: string, color: string) {
  if (!ahead.length) requestIdleCallback(paintAhead);
  ahead.push(
    () => layers.rim(role, color),
    () => layers.star(role, color),
    () => layers.heart(role),
  );
}
// How long a ward takes to open and to close, in ms
const OPEN = 1100,
  CLOSE = 450;
// While it opens each layer comes in turn, from and to these parts of the time, turning this far into its place
const LAYERS = { rim: [0, 0.6, -0.16], star: [0.2, 0.8, 0.12], heart: [0.45, 1, 0] } as const;

export class Ward {
  root = new Container();
  // Laid flat like the ground's own diamonds
  flat = new Container();
  rim: Sprite;
  star: Sprite;
  heart: Sprite;
  ground: Sprite;
  wash: Sprite;
  beam: Sprite;
  kind: 'work' | 'wait' | null = null;
  // When it last opened or closed
  since = -Infinity;
  changing = false;
  constructor(
    readonly role: string,
    readonly color: string,
  ) {
    prepare(role, color);
    const sprite = (t: Texture = Texture.EMPTY) => {
      const s = new Sprite(t);
      s.anchor.set(0.5);
      s.blendMode = 'add';
      return s;
    };
    [this.rim, this.star, this.heart] = [sprite(), sprite(), sprite()];
    this.wash = sprite(textures().glow);
    this.beam = sprite(beam());
    this.beam.anchor.set(0.5, 1);
    this.beam.y = 15;
    this.wash.setSize(REACH * 2.3);
    // The ground under it darkens, so its lines read on worn earth as well as on grass
    this.ground = sprite(textures().glow);
    this.ground.blendMode = 'normal';
    this.ground.tint = 0x0c0a18;
    this.ground.setSize(REACH * 2.7);
    this.flat.scale.set(1, 0.5);
    this.flat.addChild(this.ground, this.wash, this.rim, this.star, this.heart);
    this.root.addChild(this.flat, this.beam);
    this.root.visible = false;
  }

  private wear(kind: 'work' | 'wait') {
    const { role, color } = this,
      work = kind === 'work',
      gold = C.flame;
    this.rim.texture = work ? layers.rim(role, color) : picture('wait', gold, waiting);
    if (work) [this.star.texture, this.heart.texture] = [layers.star(role, color), layers.heart(role)];
    this.star.visible = this.heart.visible = this.beam.visible = work;
    this.wash.tint = this.beam.tint = work ? color : gold;
  }

  // `beat` is the flames' time, held while the user asks for less motion, when a ward also opens and closes at once
  show(kind: 'work' | 'wait' | null, f: { x: number; y: number }, now: number, beat: number, still: boolean) {
    if (kind !== this.kind) {
      if (kind) this.wear(kind);
      this.kind = kind;
      this.since = now;
    }
    const long = kind ? OPEN : CLOSE,
      part = still ? 1 : Math.min(1, (now - this.since) / long);
    this.changing = part < 1;
    this.root.visible = !!kind || part < 1;
    if (!this.root.visible) return;
    if (kind) this.root.position.set(Math.round(f.x), Math.round(f.y));
    const work = this.star.visible,
      light = kind ? 1 : 1 - part,
      breath = Math.sin(beat / (work ? 1800 : 600));
    for (const [name, [from, to, turn]] of Object.entries(LAYERS)) {
      const s = this[name as keyof typeof LAYERS],
        t = kind ? Math.max(0, Math.min(1, (part - from) / (to - from))) : 1,
        left = (1 - t) ** 3;
      s.rotation = turn * left * TAU;
      s.scale.set((1 - 0.35 * left) / FINE);
      s.alpha = Math.min(1, t * 2);
    }
    const opened = kind ? 1 - (1 - part) ** 3 : 1;
    this.flat.scale.set(1, 0.5);
    this.flat.alpha = light * (work ? 1 : 0.85 + 0.15 * breath);
    this.ground.alpha = 0.55 * opened;
    this.wash.alpha = (work ? 0.5 + 0.04 * breath : 0.3) * opened;
    this.beam.alpha = light * opened * (0.55 + 0.05 * breath);
  }
}

// Light standing on the ward: brightest at the ground, gone at the caster's crown, and soft at its sides
function beam() {
  if (!kept.has('beam')) {
    const [w, h] = [64, 62],
      canvas = Object.assign(document.createElement('canvas'), { width: w, height: h }),
      c = canvas.getContext('2d')!,
      img = c.createImageData(w, h);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const u = (x + 0.5 - w / 2) / (w / 2),
          // The foot is the near half of the ring, so the light follows it round
          foot = h - 15 + 15 * Math.sqrt(1 - u * u),
          k = y > foot ? 0 : (y / foot) ** 2 * (0.35 + 0.65 * u * u) * Math.min(1, (1 - Math.abs(u)) * 8);
        img.data.set([255, 255, 255, Math.round(255 * k)], (y * w + x) * 4);
      }
    c.putImageData(img, 0, 0);
    kept.set('beam', textureOf(canvas));
  }
  return kept.get('beam')!;
}
