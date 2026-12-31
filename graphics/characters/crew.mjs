// The ten animals of the crew: what each looks like, and how everyone stands, walks, sits, and works
import { any, both, draw, mirror, not, oval, poly, shift, stroke } from './model.mjs';

const DARK = '#2b1a26',
  PINK = '#e98f92',
  CREAM = '#fff0da',
  WHITE = '#fbf8f4',
  GOLD = '#f0bd4c',
  BOOT = '#7d4c33';

// The head is round and seen from the front, with the face set toward the left, where everyone looks
const HEAD = oval(0, 36.2, 12.8, 10.8, 2.12),
  AXIS = -3;
const HEAD_SHADE = not(oval(-2.4, 37.8, 13.6, 11, 2.1));
const pair = (f) => [f, mirror(f)];
// The same shape on either side of the face's middle, the far one a pixel nearer to it
const facing = (f) => any(shift(mirror(f), AXIS + 1, 0), shift(f, AXIS, 0));
const band = (y0, y1) => (x, y) => y > y0 && y < y1;

const ear = (shape, inner, color, pink = PINK, extra = []) =>
  pair(shape).map((f, k) => ({ in: f, color, marks: [[pair(inner)[k], pink], ...extra], behind: true }));
const roundEar = (color, inner, r = 4.6) => ear(oval(9.4, 45, r), oval(9.2, 44.6, r - 2.2), color, inner);
const pointedEar = (color, tip, top = 55) =>
  ear(
    poly([2.6, 42], [10.6, top], [13.6, 36]),
    poly([5.6, 42], [10.2, top - 5], [11.8, 38]),
    color,
    PINK,
    tip ? [[band(top - 4, 99), tip]] : [],
  );

// Each animal: `under` lies behind the head and `over` before it, `marks` color its fur, `tail` hangs behind the body
const KIND = {
  fox: {
    fur: '#ee8440',
    paw: '#5b3431',
    under: [
      ...pointedEar('#ee8440', '#5b3431', 56),
      // Tufts at the cheeks
      ...pair(poly([9, 36], [15.6, 31], [12.4, 30.4], [13, 27.6], [6, 27])).map((f) => ({
        in: f,
        color: CREAM,
        flat: true,
      })),
    ],
    marks: [
      [band(0, 33), CREAM],
      [facing(oval(0, 29.4, 4, 4.4)), CREAM],
      [poly([AXIS - 2.4, 40], [AXIS + 2.4, 40], [AXIS + 0.6, 33], [AXIS - 0.6, 33]), '#ee8440'],
    ],
    tail: (w) => ({
      in: stroke([4, 10, 2], [12, 9, 4.4], [16 + w, 17, 5.4], [15 + w, 25, 3], [13 + w, 29, 0.8]),
      color: '#ee8440',
      marks: [[(x, y) => y > 22 + Math.abs(((Math.floor(x) + 60) % 4) - 1.5), CREAM]],
      shade: (x, y) => x > 17.4 + w && y < 22,
    }),
  },
  cat: {
    fur: '#8f9ac4',
    paw: '#f3f1f6',
    under: pointedEar('#8f9ac4', null, 54),
    marks: [
      [any(both(oval(AXIS, 45, 0.9, 4)), ...[-3, 3].map((d) => oval(AXIS + d, 45, 0.9, 3))), '#636d9c'],
      [any(poly([9, 34], [14, 35], [14, 33.6]), poly([9, 31], [14, 31.4], [14, 30])), '#636d9c'],
      [any(oval(AXIS - 1.6, 29.6, 3, 2.6), oval(AXIS + 1.6, 29.6, 3, 2.6), oval(AXIS, 27, 4.4, 2)), '#f3f1f6'],
    ],
    tail: (w) => ({
      in: stroke([4, 10, 1.8], [12, 8, 2], [15 + w, 15, 2], [13 + w, 22, 2], [16 + w, 27, 2]),
      color: '#8f9ac4',
      marks: [
        [(x, y) => y > 11 && Math.floor(y / 3) % 2 === 0, '#636d9c'],
        [band(25, 99), '#f3f1f6'],
      ],
    }),
  },
  raccoon: {
    fur: '#9c938e',
    paw: '#463c42',
    under: roundEar('#6f6664', '#d9cfc4', 4.4),
    marks: [
      [band(0, 38.6), '#f2ebe0'],
      [any(facing(oval(5.6, 34.4, 5.8, 3.6)), poly([5, 36], [14, 36], [14, 29], [9, 31])), '#463c42'],
      [both(oval(AXIS, 42, 1.4, 8), band(33, 99)), '#6f6664'],
      [facing(oval(0, 30, 3.4, 3.4)), '#f2ebe0'],
    ],
    tail: (w) => ({
      in: stroke([4, 10, 2.4], [12, 9, 4], [16 + w, 17, 4.6], [16 + w, 25, 3.2]),
      color: '#9c938e',
      marks: [[(x, y) => Math.floor((y + x * 0.2) / 3.5) % 2 === 0 && x > 9, '#463c42']],
    }),
  },
  bear: {
    fur: '#a56b45',
    paw: '#8a5636',
    under: roundEar('#a56b45', '#dca27a', 4.8),
    marks: [[oval(AXIS, 30, 5, 3.9), '#efcda4']],
    tail: () => ({ in: oval(9, 11, 3), color: '#a56b45' }),
  },
  sheep: {
    fur: '#f3cfb2',
    paw: '#e2b899',
    under: pair(stroke([11, 35, 2], [17, 32.4, 1.6])).map((f) => ({ in: f, color: '#f3cfb2' })),
    marks: [],
    over: [
      {
        in: any(
          oval(AXIS, 45.4, 4.6, 3.8),
          ...[-1, 1].flatMap((s) => [oval(s * 5.4 - 1, 45.6, 4.4), oval(s * 10, 42.4, 4), oval(s * 12, 37.6, 3)]),
          oval(0, 48, 5.4, 3.6),
        ),
        color: '#fff7e8',
        // Two small curls in the wool
        marks: [
          [
            any(
              ...[
                [3.5, 45],
                [-7.5, 45.6],
              ].map(([x, y]) => both(oval(x, y, 2.5), not(oval(x, y, 1.5)), (_, v) => v < y + 0.6)),
            ),
            '#e3d3c0',
          ],
        ],
      },
      ...pair(any(both(oval(14, 38, 4.4), not(poly([13.6, 37], [8, 38], [8, 31], [12.4, 31]))))).map((f) => ({
        in: f,
        color: '#c9a06c',
        marks: [[(x, y) => (Math.floor(Math.atan2(y - 38, Math.abs(x) - 13.6) * 2.2) & 1) === 1, '#a87f50']],
      })),
    ],
    tail: () => ({ in: oval(9, 12, 3.6), color: '#fff7e8' }),
  },
  owl: {
    fur: '#8a6fa8',
    paw: '#6c538a',
    under: pair(poly([4, 44], [13, 53], [13, 38])).map((f) => ({
      in: f,
      color: '#8a6fa8',
      marks: [[band(49, 99), '#5d4678']],
      flat: true,
    })),
    marks: [
      [
        any(
          ...[
            [-9, 45.4],
            [6, 45.4],
            [-1.5, 43.6],
            [9.5, 41],
            [2, 46],
          ].map(([x, y]) => oval(x, y, 1, 0.7)),
        ),
        '#5d4678',
      ],
      [any(oval(AXIS - 4.6, 34.6, 5.6, 6.2), oval(AXIS + 5, 34.6, 6, 6.4)), '#f6ead6'],
      [poly([AXIS - 1.6, 47], [AXIS + 1.6, 47], [AXIS + 1.4, 36], [AXIS - 1.4, 36]), '#5d4678'],
    ],
    tail: () => ({ in: poly([4, 13], [12, 5], [14, 9], [9, 16]), color: '#5d4678' }),
  },
  rabbit: {
    fur: WHITE,
    paw: WHITE,
    under: ear(
      stroke([5.6, 44, 3], [7.4, 53, 3.4], [7.8, 60, 2]),
      stroke([5.8, 46, 1.2], [7.4, 53, 1.7], [7.7, 58, 0.8]),
      WHITE,
    ),
    marks: [],
    tail: () => ({ in: oval(10, 9.4, 3.4), color: WHITE }),
  },
  dog: {
    fur: '#edb765',
    paw: CREAM,
    under: [],
    marks: [
      [oval(AXIS + 5.4, 35.6, 4.4, 5), '#c98744'],
      [
        any(poly([AXIS - 1.4, 47], [AXIS + 1.4, 47], [AXIS + 2.4, 31], [AXIS - 2.4, 31]), oval(AXIS, 29.4, 5.8, 4.6)),
        CREAM,
      ],
    ],
    // Ears that hang down beside the face
    over: pair(stroke([9.4, 44, 2.6], [13, 39, 3], [13.6, 32, 3])).map((f) => ({
      in: f,
      color: '#a9692f',
      shade: (x, y) => y < 32,
    })),
    tail: (w) => ({
      in: stroke([4, 11, 2], [11, 13, 2.8], [14 + w, 19, 3], [11 + w, 24, 1.6]),
      color: '#edb765',
      marks: [[band(20.5, 99), CREAM]],
    }),
  },
  panda: {
    fur: WHITE,
    paw: '#3d3644',
    under: roundEar('#3d3644', '#5a5162', 4.6),
    marks: [[any(oval(AXIS - 5.4, 34, 3.4, 3.9), oval(AXIS + 5.4, 34, 3.4, 3.9)), '#3d3644']],
    tail: () => ({ in: oval(9.4, 9, 2.8), color: WHITE }),
  },
  squirrel: {
    fur: '#c4704a',
    paw: '#a4573a',
    under: [...pointedEar('#c4704a', '#7c4230', 53)],
    marks: [
      [any(oval(AXIS, 45, 1.3, 5.4), oval(AXIS - 4, 45, 0.9, 3), oval(AXIS + 4, 45, 0.9, 3)), '#7c4230'],
      [any(oval(AXIS - 4.4, 29.6, 4.6, 4), oval(AXIS + 4.6, 29.4, 5.4, 4.2)), CREAM],
    ],
    // Nearly as big as the squirrel, up the back and curling away at its top
    tail: (w) => ({
      in: any(
        stroke([4, 8, 2], [12, 8, 4.4], [17 + w, 15, 6], [18 + w, 28, 6.8], [20 + w, 37, 6]),
        stroke([20 + w, 38, 5], [26 + w, 38, 3.4], [28 + w, 33, 1.8]),
      ),
      color: '#c4704a',
      marks: [[stroke([12, 8, 1], [19 + w, 17, 2.2], [19.4 + w, 30, 2.8], [22 + w, 38, 1.8]), '#e6a279']],
    }),
  },
};

const WHO = {
  interpreter: { kind: 'fox', coat: '#456a94', trim: GOLD, neck: '#c8483f', scarf: true },
  conductor: { kind: 'cat', coat: '#5d5599', trim: GOLD, neck: '#443c7c', cape: '#443c7c' },
  researcher: { kind: 'raccoon', coat: '#b98249', trim: '#f1dfb9', neck: '#c4513f', strap: true, sleeve: '#f1dfb9' },
  coder: { kind: 'bear', coat: '#3f978c', trim: '#f3e4c4', neck: '#2f7a73', hood: true },
  writer: { kind: 'sheep', coat: '#7f9f55', trim: '#f7ecd2', neck: '#fff7e8', sleeve: '#fff7e8', wool: true },
  reviewer: { kind: 'owl', coat: '#6f5aa6', trim: '#d9b5ea', neck: '#46366e', cape: '#46366e', boots: '#e39a3a' },
  proofreader: { kind: 'rabbit', coat: '#5586c4', trim: WHITE, neck: '#3b659c', collar: true },
  tester: { kind: 'dog', coat: '#d3a53f', trim: '#7a4b2c', neck: '#c4513f', sleeve: CREAM, tagged: true },
  images: { kind: 'panda', coat: '#d687a8', trim: WHITE, neck: '#f6e6d4', sleeve: '#3d3644', daubs: true },
  librarian: { kind: 'squirrel', coat: '#5f9350', trim: '#f3e4c4', neck: '#b8503f', sleeve: '#f3e4c4' },
};
export const ROLES = Object.keys(WHO);

const EYES = {
  open: ['kk', 'kk', 'kk'],
  shut: ['..', '..', 'll'],
};
function face(kind, eyes, dy) {
  const patched = ['raccoon', 'panda'].includes(kind),
    // On a dark patch one light pixel keeps an eye from being lost
    rows = patched && eyes === 'open' ? ['wk', 'kk', 'kk'] : EYES[eyes],
    key = {
      k: patched ? '#1a1019' : DARK,
      l: patched ? '#efe6da' : DARK,
      w: '#ffffff',
      n: DARK,
      p: '#d9687a',
      m: '#8a5148',
      o: '#eb9d35',
      d: '#b96f22',
    },
    pink = ['cat', 'rabbit', 'sheep'].includes(kind),
    n = pink ? 'p' : 'n';
  const stamps = [
    { x: AXIS - 6, y: 36, rows },
    { x: AXIS + 4, y: 36, rows },
  ];
  if (kind === 'owl') stamps.push({ x: AXIS - 1, y: 33, rows: ['oo', 'oo', 'dd'] });
  else if (kind === 'bear' || kind === 'dog')
    stamps.push({ x: AXIS - 2, y: 32, rows: ['nnnn', '.nn.', '....', '.mm.'] });
  else stamps.push({ x: AXIS - 1, y: 32, rows: [n + n, '..', 'mm'] });
  return stamps.map((s) => ({ ...s, y: s.y + dy, key }));
}

const down = (l, dy) => {
  const f = (g) => g && shift(g, 0, dy);
  return { ...l, in: f(l.in), shade: f(l.shade), marks: l.marks?.map(([g, c]) => [f(g), c]) };
};

// One frame, by how far each foot and paw is from standing still, in whole pixels so nothing shimmers
function figure(
  role,
  {
    bob = 0,
    feet = [
      [0, 0],
      [0, 0],
    ],
    paws,
    wag = 0,
    eyes = 'open',
    sit = false,
  },
) {
  const who = WHO[role],
    k = KIND[who.kind],
    dy = sit ? -6 : bob,
    boots = who.boots ?? BOOT,
    sleeve = who.sleeve ?? who.coat;
  const trunk = poly([-6, 28], [6, 28], [8.6, 8], [7.6, 7], [-7.6, 7], [-8.6, 8]);
  const marks = [
    [band(0, 9), who.trim],
    // The front's opening, with its buttons, sits where the face looks
    [both((x) => x > AXIS && x < AXIS + 1, band(9, 28)), who.trim],
    ...(who.strap ? [[poly([-8, 25], [-6, 27], [9, 14], [8, 11.6]), BOOT]] : []),
    ...(who.daubs
      ? [
          [any(oval(3, 12, 1.1), oval(5, 16, 0.8)), '#f0bd4c'],
          [any(oval(1, 18.6, 1.1), oval(-6, 11, 1)), '#7fb7d6'],
        ]
      : []),
    [band(13, 15), BOOT],
    [both((x) => x > AXIS - 1 && x < AXIS + 2, band(12.4, 15.6)), GOLD],
  ];
  const legs = sit
    ? [
        { in: any(oval(-6, 4.4, 6.6, 4), oval(6, 4.4, 6.6, 4)), color: '#4b4152' },
        { in: oval(-4.5, 2.4, 3.6, 2.4), color: boots },
        { in: oval(3.5, 2.4, 3.6, 2.4), color: boots },
      ]
    : [1, 0].flatMap((i) => {
        const x = (i ? 3.5 : -3.5) + feet[i][0],
          y = feet[i][1];
        return [
          {
            in: any(
              poly([x - 2.4, 9], [x + 2.6, 9], [x + 2.6, y + 2], [x - 2.4, y + 2]),
              oval(x - 0.6, y + 2, 3.6, 2.2),
            ),
            color: boots,
            marks: [[(_, v) => v > y + 4.6 && v < y + 6, who.trim]],
          },
        ];
      });
  const arm = (i) => {
    const s = i ? 1 : -1,
      [px, py] = paws[i];
    return [
      {
        in: stroke([s * 6.4, 23.6, 2.3], [px, py + 0.6, 2.5]),
        color: sleeve,
        shade: i ? (x, y) => y < py + 3 && x > px + 1 : undefined,
      },
      { in: oval(px, py - 0.8, 2.5, 2.3), color: k.paw, flat: true },
    ];
  };
  const back = [
    k.tail(wag),
    ...(who.cape ? [{ in: poly([-7, 27], [7, 27], [12, 5], [-11, 5]), color: who.cape }] : []),
  ];
  const body = { in: trunk, color: who.coat, marks, shade: (x) => x > 5.4 };
  const neck = [
    ...(who.wool ? [{ in: any(...[-6, -2, 2, 6].map((x) => oval(x, 25, 2.9))), color: who.neck }] : []),
    ...(who.hood ? [{ in: oval(0, 26, 10, 3.6), color: who.neck }] : []),
    ...(!who.wool && !who.hood ? [{ in: oval(0, 25.6, 7.6, 2.6), color: who.neck }] : []),
    ...(who.scarf
      ? [{ in: poly([-1, 25], [3.6, 25], [4.4, 15.4], [0.4, 15.4]), color: who.neck, marks: [[band(16, 17.4), GOLD]] }]
      : []),
    ...(who.collar
      ? [
          {
            in: any(poly([AXIS + 0.5, 25], [-9, 26], [-6, 20.4]), poly([AXIS + 0.5, 25], [6, 26], [1.4, 20.4])),
            color: WHITE,
          },
        ]
      : []),
    ...(who.tagged || who.cape ? [{ in: oval(AXIS + 0.5, 22.6, 1.7), color: GOLD }] : []),
  ];
  const head = [
    ...k.under.map((l) => l),
    { in: HEAD, color: k.fur, marks: k.marks, shade: HEAD_SHADE },
    ...(k.over ?? []),
  ];
  const move = (list) => list.map((l) => down(l, dy));
  // Raised paws come before the head, hanging arms fall behind it; crossed legs lie over the coat
  return draw(
    [
      ...move(back),
      ...(sit ? [] : legs),
      ...move([...arm(0), body, ...neck, ...arm(1)]),
      ...(sit ? legs : []),
      ...move(head),
    ],
    face(who.kind, eyes, dy),
    FRAME,
  );
}
export const FRAME = { w: 64, h: 70, foot: 26, base: 4 };

const REST = [
  [-9.5, 14],
  [9.5, 14],
];
const walk = (k) => {
  const x = [4, 2, -2, -4, -2, 2],
    lift = [0, 0, 0, 0, 2, 2],
    j = (k + 3) % 6;
  return {
    bob: k % 3 === 1 ? 1 : 0,
    feet: [
      [-x[k], lift[k]],
      [-x[j], lift[j]],
    ],
    paws: [
      [-9.5 + x[k] / 2, 14.5],
      [9.5 + x[j] / 2, 14.5],
    ],
    wag: k % 3 === 1 ? 1 : 0,
  };
};
// At work both paws are held open over the circle, empty: what someone is at is told by the circle's own signs
const open = (t, more = {}) => ({
  paws: [
    [-9.5 - 4 * t, 14 + 5 * t],
    [9.5 + 4 * t, 14 + 5 * t],
  ],
  ...more,
});
const SAT = {
  sit: true,
  paws: [
    [-7, 14.5],
    [7, 14.5],
  ],
};

export const POSES = {
  idle: [{ paws: REST }, { paws: REST, eyes: 'shut' }],
  walk: [0, 1, 2, 3, 4, 5].map(walk),
  sit: [SAT, { ...SAT, eyes: 'shut' }],
  castStart: [open(0.3), open(0.7)],
  castLoop: [open(1), open(1.2)],
};
export const frameOf = (role, pose, k) => figure(role, POSES[pose][k]);
