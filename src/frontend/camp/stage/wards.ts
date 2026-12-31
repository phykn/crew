import { Container, Graphics, Sprite, Texture } from 'pixi.js';
import { COLOR as C } from '../palette.js';
import { textureOf } from './bake';
import { textures } from './light';

// Work is a ward cast on the ground round whoever is at it, each role's with its own signs and in its own color: a rim
// and a star that turn slowly against each other, a sign at its heart, light standing up from it, and what drifts up
// out of it. Nothing over the head moves

const TAU = Math.PI * 2;
// A ward is drawn from straight above and laid flat after; this many camp units from its middle to its rim
const REACH = 27;
// Its picture's pixels to a camp unit, near the people's own
const FINE = 2;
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

// What each role's ward is drawn with: `rim` between its two outer circles, `star` inside them, `heart` in the middle,
// and `mote`, the shape that drifts up, in rows of pixels. Radii are in camp units, the rim's band being 21.5 to 26
type Design = { rim: (c: Pen) => void; star: (c: Pen) => void; heart: (c: Pen) => void; mote: string[] };
const DESIGNS: Record<string, Design> = {
  // The lead's sun: rays all round, for whoever calls the others together
  interpreter: {
    rim: (c) => times(16, (t, k) => petal(c, t, 22, k % 2 ? 24.5 : 26, 0.012, true)),
    star: (c) => {
      star(c, 8, 3, 21);
      times(8, (t) => circle(c, 1.5, polar(21, t), true));
    },
    heart: (c) => times(8, (t, k) => petal(c, t, 4, k % 2 ? 8 : 11, 0.05, true)),
    mote: ['.w.', 'wcw', '.w.'],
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
    mote: ['..w..', '..c..', 'wcwcw', '..c..', '..w..'],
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
    mote: ['.cc.', 'c..w', 'c..c', '.cc.'],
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
    mote: ['cc', 'cw'],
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
    mote: ['..w', '.cc', 'cc.'],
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
    mote: ['..w', '.cc', '.cc', 'c..'],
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
    mote: ['c.c', 'ccw', '.c.'],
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
    mote: ['.c.', 'c.w', '.c.'],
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
    mote: ['.c', 'cw', 'c.'],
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
    mote: ['.ww.', 'cccc', '.cc.'],
  },
};

const mix = (a: string, b: string, f: number) => {
  const [p, q] = [a, b].map((h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)));
  return `rgb(${p.map((v, i) => Math.round(v + (q[i] - v) * f)).join(', ')})`;
};

// Every line is laid twice, wide and faint and then thin and bright, so it glows on the dark ground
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
      [3.8, 0.26, 0],
      [1.1, 0.95, 0.12],
    ]) {
      c.lineWidth = width;
      c.globalAlpha = alpha;
      c.strokeStyle = c.fillStyle = mix(color, '#ffffff', white);
      draw(c);
    }
    kept.set(key, textureOf(canvas));
  }
  return kept.get(key)!;
}

const bounds = (c: Pen) => {
  circle(c, 26.4);
  circle(c, 21.4);
};
// Someone who waits on the user stands in one still ring of gold, the same for all, that brightens and dims slowly
const waiting = (c: Pen) => {
  circle(c, 24.5);
  circle(c, 17);
  times(12, (t) => petal(c, t, 18, 23.4, 0.016, true));
};
// How long a ward takes to open and to close, in ms
const OPEN = 650,
  CLOSE = 450;
const MOTES = 9;
// The turns take this long, in ms, slow enough to be seen only when looked at
const TURN = { rim: 48000, star: -36000 };
// What drifts up steps about 15 times a second, however often the camp is drawn
const STEP = 60;

export class Ward {
  root = new Container();
  // What rises on the viewer's side of the caster
  front = new Graphics();
  back = new Graphics();
  // Laid flat like the ground's own diamonds
  flat = new Container();
  rim: Sprite;
  star: Sprite;
  heart: Sprite;
  wash: Sprite;
  beam: Sprite;
  kind: 'work' | 'wait' | null = null;
  // When it last opened or closed
  since = -Infinity;
  changing = false;
  stepped = -Infinity;
  design: Design;
  bright: string;
  constructor(
    readonly role: string,
    readonly color: string,
  ) {
    this.design = DESIGNS[role];
    this.bright = mix(color, '#ffffff', 0.65);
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
    this.beam.y = 12;
    this.wash.setSize(REACH * 2.2);
    this.flat.scale.set(1, 0.5);
    this.flat.addChild(this.wash, this.rim, this.star, this.heart);
    this.root.addChild(this.flat, this.beam, this.back);
    this.root.visible = this.front.visible = false;
  }

  private wear(kind: 'work' | 'wait') {
    const { role, color, design } = this,
      work = kind === 'work',
      gold = C.flame;
    this.rim.texture = work
      ? picture(`${role} rim`, color, (c) => (bounds(c), design.rim(c)))
      : picture('wait', gold, waiting);
    if (work) {
      this.star.texture = picture(`${role} star`, color, design.star);
      this.heart.texture = picture(`${role} heart`, '#ffe9a8', design.heart);
    }
    for (const s of [this.rim, this.star, this.heart]) s.scale.set(1 / FINE);
    this.star.visible = this.heart.visible = this.beam.visible = work;
    this.wash.tint = this.beam.tint = work ? color : gold;
    this.rim.rotation = this.star.rotation = 0;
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
    this.root.visible = this.front.visible = !!kind || part < 1;
    if (!this.root.visible) return;
    // It springs open a little past its size, and sinks shut
    const left = part - 1,
      open = kind ? 1 + left * left * (2.4 * left + 1.4) : 1 - part * 0.25,
      light = kind ? Math.min(1, part * 1.6) : 1 - part;
    if (kind) {
      this.root.position.set(Math.round(f.x), Math.round(f.y));
      this.front.position.copyFrom(this.root.position);
    }
    const work = this.star.visible,
      breath = Math.sin(beat / (work ? 1300 : 380));
    this.flat.scale.set(open, open * 0.5);
    this.flat.alpha = light * (work ? 1 : 0.85 + 0.15 * breath);
    this.wash.alpha = work ? 0.42 + 0.05 * breath : 0.3;
    this.beam.alpha = light * (0.5 + 0.06 * breath) + (kind ? 0.5 * (1 - part) : 0);
    this.back.alpha = this.front.alpha = light;
    if (work) {
      this.rim.rotation = (beat / TURN.rim) * TAU;
      this.star.rotation = (beat / TURN.star) * TAU;
    }
    if (Math.abs(beat - this.stepped) < STEP) return;
    this.stepped = beat;
    this.front.clear();
    this.back.clear();
    if (work) this.rise(beat);
  }

  // Motes come up round the rim, the near ones before the caster and the far ones behind
  private rise(now: number) {
    const { mote } = this.design;
    for (let i = 0; i < MOTES; i++) {
      const t = (now / 5200 + i / MOTES) % 1,
        a = i * 2.4 + 0.5,
        y = Math.sin(a) * 11,
        g = y > 0 ? this.front : this.back,
        x = Math.cos(a) * 22 + Math.sin(t * 5 + i) * 1.6,
        up = t * 34,
        alpha = Math.min(1, Math.sin(Math.PI * t) * 1.5),
        [x0, y0] = [Math.round(x - mote[0].length / 2), Math.round(y - up - mote.length / 2)];
      mote.forEach((row, j) =>
        [...row].forEach((ch, k) => {
          if (ch !== '.') g.rect(x0 + k, y0 + j, 1, 1).fill({ color: ch === 'w' ? this.bright : this.color, alpha });
        }),
      );
    }
  }
}

// Light standing on the ward: brightest at the ground, gone at the caster's crown, and soft at its sides
function beam() {
  if (!kept.has('beam')) {
    const [w, h] = [52, 62],
      canvas = Object.assign(document.createElement('canvas'), { width: w, height: h }),
      c = canvas.getContext('2d')!,
      img = c.createImageData(w, h);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const u = (x + 0.5 - w / 2) / (w / 2),
          // The foot is the near half of the ring, so the light follows it round
          foot = h - 12 + 12 * Math.sqrt(1 - u * u),
          k = y > foot ? 0 : (y / foot) ** 2 * (0.35 + 0.65 * u * u) * Math.min(1, (1 - Math.abs(u)) * 8);
        img.data.set([255, 255, 255, Math.round(255 * k)], (y * w + x) * 4);
      }
    c.putImageData(img, 0, 0);
    kept.set('beam', textureOf(canvas));
  }
  return kept.get('beam')!;
}
