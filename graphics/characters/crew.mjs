// The ten animals of the crew: what each looks like, and how everyone stands, walks, sits, and casts
import { ball, blade, blend, draw, hoop, joint, limb, ring } from './model.mjs';

const DARK = '#2b1a26',
  PINK = '#f29a9a',
  CREAM = '#fff1dc',
  WHITE = '#ffffff',
  GOLD = '#f2c14e',
  LEATHER = '#8a5434';

// Where the head sits on the body and how large it is, and the head's own solids, given around its middle. The body is
// given short and drawn taller, so nobody is a head on two feet
const HEAD = [0, 1, 47],
  SIZE = 0.84,
  TALL = 1.22;
const both = (make) => [-1, 1].flatMap((s) => make(s));
const on = (f) => (x, y, z) => f((x - HEAD[0]) / SIZE, (y - HEAD[1]) / SIZE, (z - HEAD[2]) / SIZE);
const taller = (j) => ({
  go: (p) => j.go(p).map((c, a) => (a === 2 ? c * TALL : c)),
  undo: (x, y, z) => j.undo(x, y, z / TALL),
});

const pointed = (fur, tip, long = 25, wide = 7.5) =>
  both((s) => [
    { d: blade([s * 11, -2, 10], [s * 15, -3, long], wide, 1.6), color: (x, y, z) => (z > long - 5 ? tip : fur) },
    { d: blade([s * 11.4, 0.9, 11], [s * 14.6, -0.4, long - 5], wide - 3, 0.8), color: PINK },
  ]);
const rounded = (fur, inner, r = 6.6) =>
  both((s) => [
    { d: ball(s * 14, -2, 14, r, 4, r), color: fur },
    { d: ball(s * 14, 0.8, 14, r - 2.8, 2.6, r - 2.8), color: inner },
  ]);
const EARS = {
  fox: () => pointed('#f0843a', '#5a2f2a', 27, 8.5),
  cat: () => pointed('#8f98cf', '#8f98cf', 24, 8),
  raccoon: () => rounded('#8d8078', '#e8dccb', 6.2),
  bear: () => rounded('#a9683f', '#e7b184', 6.8),
  sheep: () => both((s) => [{ d: limb([s * 15, 0, 2], [s * 25, 1, -3], 4, 2.4), color: '#e8c4a8' }]),
  owl: () => both((s) => [{ d: limb([s * 10, 1, 13], [s * 17, -1, 23], 5, 0.8), color: '#8d6bb0' }]),
  rabbit: () => [
    { d: blade([-7, -2, 13], [-9, -4, 34], 4.6, 3.8, 0.6), color: WHITE },
    { d: blade([-7, 0.4, 16], [-8.8, -1.7, 32], 2.3, 1.8, 0.6), color: PINK },
    { d: blade([7, -2, 13], [9, -4, 34], 4.6, 3.8, 0.6), color: WHITE },
    { d: blade([7, 0.4, 16], [8.8, -1.7, 32], 2.3, 1.8, 0.6), color: PINK },
  ],
  dog: () =>
    both((s) => [{ d: blend(3, ball(s * 16, -1, 8, 5, 5, 6), ball(s * 20, 0, -2, 4.6, 6, 10)), color: '#b9742f' }]),
  panda: () => rounded('#3b3344', '#3b3344', 6.8),
  squirrel: () =>
    both((s) => [
      { d: limb([s * 11, -2, 12], [s * 13, -3, 24], 5.4, 1), color: '#c96f45' },
      { d: ball(s * 11.6, 1.6, 14, 2.6, 2.4, 3.4), color: '#f6cfae' },
    ]),
};

// What the face's fur does past one color, by where on the head it is
const FUR = {
  fox: (x, y, z) => (z < -3 - 0.25 * Math.abs(x) + (Math.abs(x) > 9 ? 4 : 0) && y > -2 ? CREAM : '#f0843a'),
  cat: (x, y, z) =>
    z < -6 && y > 6 && Math.abs(x) < 9
      ? '#e9ebff'
      : z > 10 && Math.abs(x) < 7 && Math.round(x / 2.6) % 2 === 0 && y > -4
        ? '#6b72ad'
        : '#8f98cf',
  raccoon: (x, y, z) => {
    if (y < 1) return '#8d8078';
    const band = Math.abs(z - 0.2 + Math.abs(x) * 0.18);
    return band < 5 && Math.abs(x) > 2.6 ? '#4a3d42' : band < 8 || z < -6 ? '#f7ecda' : '#a1948a';
  },
  bear: () => '#a9683f',
  sheep: () => '#ffe3cb',
  owl: (x, y, z) => (y > 4 && Math.hypot(Math.abs(x) - 7.4, (z + 0.5) * 0.92) < 8.6 ? '#fbeedb' : '#8d6bb0'),
  rabbit: () => WHITE,
  dog: (x, y, z) => (y > 0 && (z < -5 || (Math.abs(x) < 2.6 && z < 14)) ? CREAM : '#f0b455'),
  panda: (x, y, z) =>
    y > 3 && Math.hypot((Math.abs(x) - 8.2) * 1.05, z + 1.6 - (9 - Math.abs(x)) * 0.35) < 5.7 ? '#3b3344' : WHITE,
  squirrel: (x, y, z) => (z < -4 && y > 2 ? '#ffe6c8' : Math.abs(x) < 2.4 && z > 6 ? '#8a4630' : '#c96f45'),
};

const tailOf = {
  fox: (w) => [
    {
      d: blend(6, limb([2, -9, 10], [8 + w, -20, 15], 4, 8), limb([8 + w, -20, 15], [15 + w * 2, -25, 30], 8, 3)),
      color: (x, y, z) => (z > 25 ? CREAM : '#f0843a'),
    },
  ],
  cat: (w) => [
    {
      d: blend(
        4,
        limb([2, -9, 9], [10, -18, 9], 2.8),
        limb([10, -18, 9], [15 + w, -20, 22], 2.8),
        limb([15 + w, -20, 22], [11 + w * 2, -20, 30], 2.8, 2.6),
      ),
      color: (x, y, z) => (z > 26 ? '#e9ebff' : '#8f98cf'),
    },
  ],
  raccoon: (w) => [
    {
      d: blend(6, limb([2, -9, 9], [10 + w, -19, 14], 4, 7), limb([10 + w, -19, 14], [16 + w * 2, -23, 28], 7, 3.6)),
      color: (x, y, z) => (Math.floor((z + x * 0.3) / 4.4) % 2 ? '#4a3d42' : '#a1948a'),
    },
  ],
  bear: () => [{ d: ball(2, -12, 12, 4), color: '#a9683f' }],
  sheep: () => [{ d: ball(2, -12, 13, 5), color: '#fff6e6' }],
  owl: (w) => [{ d: blade([2, -9, 11], [6 + w, -20, 4], 6, 4, 0.6), color: '#6f5196' }],
  rabbit: () => [{ d: ball(3, -13, 12, 5.4), color: WHITE }],
  dog: (w) => [
    {
      d: blend(
        4,
        limb([2, -9, 11], [8 + w, -17, 18], 3.6, 4.6),
        limb([8 + w, -17, 18], [6 + w * 2, -14, 27], 4.6, 2.4),
      ),
      color: (x, y, z) => (z > 23 ? CREAM : '#f0b455'),
    },
  ],
  panda: () => [{ d: ball(2, -12, 12, 4), color: WHITE }],
  // Nearly as big as the squirrel, up the back and curling away at its top
  squirrel: (w) => [
    {
      d: blend(
        7,
        limb([3, -9, 8], [11, -20, 14], 4, 8),
        limb([11, -20, 14], [15 + w, -22, 34], 8, 9),
        limb([15 + w, -22, 34], [25 + w, -25, 42], 8, 4),
      ),
      color: (x, y, z) => (x > 17 + w * 0.5 + (z - 20) * 0.1 ? '#e9a271' : '#c96f45'),
    },
  ],
};

// The solids and pixels each wears or holds; `hand` is where the casting hand is
const HELD = {
  // A herald's bell, a planner's rolled plan, a lens, a hammer, a quill, a lantern, a red pencil, a flask, a brush, and a key
  interpreter: (x, y, z) => [
    { d: limb([x, y, z], [x, y, z + 5], 1.2), color: LEATHER },
    {
      d: blend(2, limb([x, y, z + 11], [x, y, z + 6.5], 2.4, 5.2), ring(x, y, z + 5, 4.6, 1.2)),
      color: GOLD,
    },
    { d: ball(x, y + 1, z + 3.6, 1.7), color: '#fff0a8' },
  ],
  conductor: (x, y, z) => [
    { d: limb([x + 1, y, z - 5], [x - 2, y, z + 13], 2.6), color: '#f3e6c4' },
    { d: ring(x - 0.4, y, z + 4, 2.4, 1), color: '#b5524a' },
  ],
  researcher: (x, y, z) => [
    { d: limb([x, y, z - 4], [x, y, z + 6], 1.4), color: LEATHER },
    { d: hoop(x, y, z + 12, 5.6, 1.3), color: GOLD },
    { d: ball(x, y, z + 12, 5, 0.8, 5), color: '#bdf1ff' },
  ],
  coder: (x, y, z) => [
    { d: limb([x, y, z - 5], [x, y, z + 11], 1.4), color: LEATHER },
    { d: limb([x - 5, y, z + 12], [x + 5, y, z + 12], 3.6), color: '#9fd9d4' },
  ],
  writer: (x, y, z) => [
    { d: limb([x + 1.5, y, z - 5], [x - 1, y, z + 6], 0.9), color: '#d8c49a' },
    {
      d: blade([x - 1, y, z + 5], [x - 6, y, z + 19], 3.6, 0.8, 0.5),
      color: (px) => (px < x - 3 ? '#e9ffd0' : '#a7d957'),
    },
  ],
  reviewer: (x, y, z) => [
    { d: limb([x, y, z - 2], [x, y, z + 3], 1), color: GOLD },
    { d: ball(x, y, z + 8.5, 4, 4, 4.6), color: '#ecc4ff' },
    { d: ring(x, y, z + 4.2, 3.4, 1.3), color: GOLD },
    { d: limb([x, y, z + 12.6], [x, y, z + 14], 3.4, 0.6), color: GOLD },
  ],
  proofreader: (x, y, z) => [
    { d: limb([x + 1, y, z - 4], [x - 3, y, z + 12], 1.9), color: '#ec5a58' },
    { d: limb([x - 3, y, z + 12], [x - 4.2, y, z + 16.6], 1.9, 0.4), color: '#ffe2b8' },
  ],
  tester: (x, y, z) => [
    { d: ball(x, y, z + 6, 5.4), color: (px, py, pz) => (pz < z + 6.6 ? '#ffd84a' : '#e6f6f2') },
    { d: limb([x, y, z + 10], [x, y, z + 14.5], 1.9), color: '#e6f6f2' },
    { d: limb([x, y, z + 15], [x, y, z + 16.4], 2.1), color: LEATHER },
  ],
  images: (x, y, z) => [
    { d: limb([x + 1, y, z - 6], [x - 1.4, y, z + 8], 1.3), color: LEATHER },
    { d: limb([x - 1.4, y, z + 8], [x - 1.9, y, z + 11], 2), color: GOLD },
    { d: limb([x - 1.9, y, z + 12], [x - 3, y, z + 18], 2.9, 0.6), color: '#ff7fc0' },
  ],
  librarian: (x, y, z) => [
    { d: hoop(x, y, z + 14, 3.6, 1.5), color: GOLD },
    { d: limb([x, y, z + 10], [x, y, z - 6], 1.3), color: GOLD },
    { d: limb([x, y, z - 5], [x - 4, y, z - 5], 1.2), color: GOLD },
    { d: limb([x, y, z - 1], [x - 3.4, y, z - 1], 1.2), color: GOLD },
  ],
};

const scarf = (color) => [
  { d: ring(0, 0, 28.4, 7.4, 3.4), color },
  { d: blade([-3, 8, 26], [-5, 11, 16], 3, 3.4, 0.5), color },
];
const cape = (color, lining) => [
  { d: blend(3, limb([0, -5, 26], [0, -9, 9], 8, 13)), color: (x, y) => (y > -4 ? lining : color) },
  { d: ring(0, 0, 28, 7.6, 2.4), color },
];
const WHO = {
  interpreter: {
    kind: 'fox',
    arm: '#46688c',
    coat: '#46688c',
    trim: GOLD,
    legs: '#3d3350',
    hand: '#5a2f2a',
    body: () => [...scarf('#c9564a')],
  },
  conductor: {
    kind: 'cat',
    arm: '#635c9c',
    coat: '#635c9c',
    trim: '#ffe27a',
    legs: '#3b3568',
    hand: '#e9ebff',
    body: () => [...cape('#473d8f', '#b9a8ff'), { d: ball(0, 9.4, 26, 2.2), color: '#ffe27a' }],
  },
  researcher: {
    kind: 'raccoon',
    arm: '#f3dfb8',
    coat: '#b9743c',
    trim: '#6d4327',
    legs: '#5d4a3a',
    hand: '#4a3d42',
    body: () => [
      { d: ring(0, 0, 28, 7.4, 3), color: '#d9503f' },
      { d: limb([-8, 3, 27], [9, 8, 13], 1.3), color: LEATHER },
      { d: ball(12, 4, 11, 4, 4.6, 5), color: LEATHER },
    ],
  },
  coder: {
    kind: 'bear',
    arm: '#4a978c',
    coat: '#4a978c',
    trim: '#f7e6c4',
    legs: '#4b4a66',
    hand: '#a9683f',
    // A hood down on the shoulders
    body: () => [{ d: ring(0, -1.6, 28, 8.4, 3.8), color: '#3d8076' }],
  },
  writer: {
    kind: 'sheep',
    arm: '#fff6e6',
    coat: '#83a05a',
    trim: '#fff1dc',
    legs: '#5c4632',
    hand: '#e8c4a8',
    body: () => [{ d: ring(0, 0, 27.8, 7, 3.6), color: '#fff6e6' }],
    head: () => [
      {
        d: blend(
          2.4,
          ...[
            [0, 2, 17, 8],
            [-9, 2, 14.5, 7],
            [9, 2, 14.5, 7],
            [-15, -2, 8, 6.4],
            [15, -2, 8, 6.4],
            [-4, 9, 13, 5.6],
            [5, 9, 13, 5.6],
            [0, -9, 10, 12],
            [-11, -9, 0, 8],
            [11, -9, 0, 8],
            [0, -11, -4, 10],
            [0, -4, 20, 6],
          ].map(([x, y, z, r]) => ball(x, y, z, r)),
        ),
        color: '#fff6e6',
      },
      ...both((s) => [
        {
          d: blend(2, limb([s * 13, 1, 11], [s * 20, 2, 9], 3.4, 3), limb([s * 20, 2, 9], [s * 21, 5, 3], 3, 1.2)),
          color: '#c79a62',
        },
      ]),
    ],
  },
  reviewer: {
    kind: 'owl',
    arm: '#7c5aa3',
    coat: '#4d3a78',
    trim: '#e6b8ff',
    legs: '#5b468a',
    hand: '#8d6bb0',
    body: () => [...cape('#3b2c60', '#7c5aa3'), { d: ball(0, 9, 26, 2.2), color: GOLD }],
  },
  proofreader: {
    kind: 'rabbit',
    arm: '#5a83bd',
    coat: '#5a83bd',
    trim: WHITE,
    legs: '#2e4a86',
    hand: WHITE,
    body: () => [{ d: ring(0, 0, 28, 6.8, 2.8), color: WHITE }],
  },
  tester: {
    kind: 'dog',
    arm: CREAM,
    coat: '#d6ab4a',
    trim: '#7d4a2c',
    legs: '#6b5138',
    hand: CREAM,
    body: () => [
      { d: ring(0, 0, 28, 7.2, 3), color: '#d9503f' },
      { d: ball(0, 9, 24.6, 2.4), color: GOLD },
    ],
  },
  images: {
    kind: 'panda',
    arm: '#3b3344',
    coat: '#d48aa8',
    trim: WHITE,
    legs: '#3b3344',
    hand: '#3b3344',
    body: () => [{ d: ring(0, 0, 28, 7, 2.8), color: '#fff1dc' }],
  },
  librarian: {
    kind: 'squirrel',
    arm: '#f7e6c4',
    coat: '#5f9a4a',
    trim: '#f7e6c4',
    legs: '#6b4a34',
    hand: '#c96f45',
    body: () => [{ d: ring(0, 0, 28, 7, 2.8), color: '#c0483a' }],
  },
};
export const ROLES = Object.keys(WHO);

// Eyes, nose, and mouth in whole pixels: the far eye is a pixel narrower, being turned away
const pair = (near, far) => ({ near, far });
// Small and plain: the animal does the charming, not its eyes
const OPEN = pair(['.kk', 'kkk', 'kkk', 'kk.'], ['kk', 'kk', 'kk', 'kk']),
  SHUT = pair(['...', '...', 'lll', '...'], ['..', '..', 'll', '..']);
// On a dark patch one light pixel keeps the eye from being lost
const PATCHED = pair(['wkk', 'kkk', 'kkk', 'kk.'], ['wk', 'kk', 'kk', 'kk']);
const MUZZLE = {
  fox: [7, 5.4, 5.6, -7.4],
  cat: [6.2, 3.4, 4, -7],
  raccoon: [6, 5, 4.4, -7.4],
  bear: [7.4, 5, 5.4, -7],
  sheep: [6, 3, 4, -7],
  rabbit: [5.8, 3, 3.8, -6.8],
  dog: [7.4, 5.4, 5.4, -7],
  panda: [6.8, 4, 4.8, -7.2],
  squirrel: [6.4, 4, 4.4, -7],
};
const MUZZLE_COLOR = {
  fox: CREAM,
  cat: '#e9ebff',
  raccoon: '#f7ecda',
  bear: '#f0c89c',
  sheep: '#fff0e0',
  rabbit: WHITE,
  dog: CREAM,
  panda: WHITE,
  squirrel: '#ffe6c8',
};

function face(kind, eyes, at) {
  // A shut eye on a dark patch is drawn light, or it would be lost there
  const key = {
      l: ['raccoon', 'panda'].includes(kind) ? '#f7ecda' : DARK,
      k: DARK,
      w: WHITE,
      o: '#f0a030',
      O: '#b96a1a',
    },
    e = kind === 'owl' ? 7.4 : 8.2,
    y = 15.4;
  if (eyes === OPEN && ['raccoon', 'panda'].includes(kind)) eyes = PATCHED;
  const stamps = [
    { on: [e, y - 0.6, 0], at, rows: eyes.near, key },
    { on: [-e, y - 0.6, 0], at, rows: eyes.far, key },
  ];
  if (kind === 'owl') return [...stamps, { on: [0, 18, -4.4], at, rows: ['ooo', 'oOo', '.O.'], key }];
  const [, deep, , z] = MUZZLE[kind],
    pink = ['cat', 'rabbit', 'sheep'].includes(kind);
  const nose = { ...key, n: pink ? '#e56a7c' : DARK };
  return [
    ...stamps,
    { on: [0, 14.6 + deep, z + 2.6], at, rows: ['nnn', '.n.'], key: nose },
    { on: [0, 14.4 + deep, z + 0.2], at, rows: ['dd'], key: { d: '#7a4242' } },
  ];
}

// One frame: how far each foot, hand, and the whole body has moved from standing still
function figure(
  role,
  {
    bob = 0,
    lean = 0,
    feet = [
      [0, 0],
      [0, 0],
    ],
    hands,
    head = {},
    wag = 0,
    eyes = OPEN,
    held = 0,
    sit = false,
  },
) {
  const who = WHO[role],
    { kind } = who,
    drop = sit ? -8.5 : bob,
    trunk = joint([0, 0, 10], { nod: lean, move: [0, 0, drop] }),
    skull = joint([0, 0, 36], {
      nod: lean * 0.6 + (head.nod ?? 0),
      tilt: head.tilt ?? 0,
      turn: head.turn ?? 0,
      move: [0, lean * 0.12, drop * TALL],
    }),
    upright = taller(joint([0, 0, 0])),
    trunkAt = taller(trunk),
    fur = FUR[kind],
    [mw, md, mh, mz] = MUZZLE[kind] ?? [];
  const onHead = (list) =>
    list.map((p) => ({ ...p, d: on(p.d), color: typeof p.color === 'string' ? p.color : on(p.color), at: skull }));
  const headParts = onHead([
    {
      d: blend(6, ball(0, 0, 1, 19, 16, 16.4), ball(-10, 4, -6, 9.6, 9, 8.4), ball(10, 4, -6, 9.6, 9, 8.4)),
      color: fur,
    },
    ...(mw ? [{ d: ball(0, 13, mz, mw, md + 1.4, mh), color: MUZZLE_COLOR[kind], shade: -0.8 }] : []),
    ...EARS[kind](),
    ...(who.head?.() ?? []),
  ]);
  const hem = (x, y, z) => (Math.abs(x) < 1 && y > 0 && z > 9 && kind !== 'owl' ? who.trim : who.coat);
  const body = [
    { d: blend(2, limb([0, 0, 14.5], [0, 0, 26], 9.8, 6.6), ring(0, 0, 8.4, 8.8, 1.6)), color: hem },
    { d: ring(0, 0, 15.6, 10, 1.3, 1.5), color: LEATHER },
    { d: ball(0, 11, 15.6, 2, 1.2, 2), color: GOLD },
    ...tailOf[kind](wag),
    ...who.body(),
  ].map((p) => ({ ...p, at: trunkAt }));
  const boots = kind === 'owl' ? '#f0a030' : LEATHER;
  const legs = sit
    ? both((s) => [
        { d: limb([s * 6, 1, 4.6], [s * 13, 8, 4], 5, 4.4), color: who.legs },
        { d: limb([s * 13, 8, 4], [s * 2, 13, 3], 4.2, 3.6), color: who.legs },
        { d: ball(-s * 3, 13.5 + s, 3.2, 5, 4, 3.4), color: boots },
      ])
    : [-1, 1].flatMap((s, i) => {
        const [fy, fz] = feet[i];
        return [
          { d: limb([s * 5, 0, 10 + bob], [s * 5.4, fy, 5 + fz], 4.8, 4.2), color: who.legs },
          {
            d: blend(
              2,
              ball(s * 5.6, fy + 1.8, 3.2 + fz, 4.8, 6.6, 3.6),
              limb([s * 5.4, fy, 3 + fz], [s * 5.4, fy, 6.4 + fz], 4.4),
            ),
            color: boots,
          },
        ];
      });
  const arms = [-1, 1].flatMap((s, i) => {
    const [hx, hy, hz] = hands[i],
      shoulder = trunk.go([s * 8, 0, 24.6]),
      hand = trunk.go([hx, hy, hz]),
      mid = shoulder.map((c, a) => c + (hand[a] - c) * 0.72);
    return [
      { d: limb(shoulder, mid, 3.4, kind === 'owl' ? 5 : 4.4), color: who.arm },
      { d: ball(...hand, 3.9), color: who.hand },
    ];
  });
  const [tx, ty, tz] = upright.go(trunk.go(hands[0])),
    tool = held ? HELD[role](tx, ty + 3, tz + 1) : [];
  const stretched = [...legs, ...arms].map((p) => ({ ...p, at: upright }));
  return draw([...headParts, ...body, ...stretched, ...tool], face(kind, eyes, skull && headJoint(skull)), FRAME);

  // Stamps are placed around the head's middle, in the same joint its solids hang from
  function headJoint(j) {
    j.go0 ??= j.go;
    j.go = ([x, y, z]) => j.go0([x * SIZE + HEAD[0], y * SIZE + HEAD[1], z * SIZE + HEAD[2]]);
    return j;
  }
}
const FRAME = { w: 84, h: 110, foot: 38 };

const REST = [
  [-12.6, 3, 13.4],
  [12.6, 3, 13.4],
];
const walk = (n, k) => {
  const a = (k / n) * 2 * Math.PI,
    foot = (t) => [Math.cos(t) * 7, Math.max(0, -Math.sin(t)) * 5];
  return {
    bob: 0.9 * Math.abs(Math.sin(a)),
    lean: 3,
    feet: [foot(a), foot(a + Math.PI)],
    hands: [
      [-12.6, 3 - Math.cos(a) * 8, 14.4 + Math.abs(Math.cos(a)) * 2],
      [12.6, 3 + Math.cos(a) * 8, 14.4 + Math.abs(Math.cos(a)) * 2],
    ],
    wag: Math.cos(a),
  };
};
// From standing to arms up with the thing they cast with, t from 0 to 1
const raise = (t, more = {}) => ({
  hands: [
    [-12.6 - 6 * t, 3 + 9 * t, 13.4 + 7 * t],
    [12.6 - 0.6 * t, 3 + 5 * t, 13.4 + 3 * t],
  ],
  held: t > 0.3,
  ...more,
});
const cast = (k) => {
  const a = (k / 4) * 2 * Math.PI,
    p = raise(1, { bob: 0.3 + 0.3 * Math.sin(a), wag: 0.8 * Math.cos(a) });
  p.hands = p.hands.map(([x, y, z], i) => [x + Math.cos(a) * 0.8, y, z + Math.sin(a + i * Math.PI)]);
  return p;
};
const START = [
  { hands: REST, bob: -0.8, eyes: SHUT },
  raise(0.4, { bob: -0.3 }),
  raise(0.85, { bob: 0.3 }),
  raise(1.04, { bob: 0.6 }),
];
const SAT = {
  sit: true,
  hands: [
    [-9, 10, 14.6],
    [9, 10, 14.6],
  ],
  head: { nod: 2 },
};

export const POSES = {
  idle: [{ hands: REST }, { hands: REST, eyes: SHUT, wag: 1 }],
  walk: [0, 1, 2, 3, 4, 5].map((k) => walk(6, k)),
  sit: [SAT, { ...SAT, eyes: SHUT, wag: 1 }],
  castStart: START,
  castLoop: [0, 1, 2, 3].map(cast),
};
export const frameOf = (role, pose, k) => figure(role, POSES[pose][k]);
