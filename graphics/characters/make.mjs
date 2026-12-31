// Draws the crew: node graphics/characters/make.mjs [role ...] writes src/frontend/camp/art/people/<role>.js and a sheet
// of every frame at graphics/characters/<role>.png; --look <file> only writes one picture of everyone's main poses
import fs from 'node:fs';
import path from 'node:path';
import { deflateSync, crc32 } from 'node:zlib';
import { FRAME, POSES, ROLES, frameOf } from './crew.mjs';

const HERE = import.meta.dirname,
  PEOPLE = path.join(HERE, '../../src/frontend/camp/art/people'),
  LETTERS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

function png(file, w, h, at, zoom) {
  const row = w * zoom * 4 + 1,
    raw = Buffer.alloc(row * h * zoom);
  for (let y = 0; y < h * zoom; y++)
    for (let x = 0; x < w * zoom; x++) {
      const c = at(Math.floor(x / zoom), Math.floor(y / zoom));
      if (c) raw.set([...[1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)), 255], y * row + 1 + x * 4);
    }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]),
      out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w * zoom, 0);
  head.writeUInt32BE(h * zoom, 4);
  head.set([8, 6], 8);
  fs.writeFileSync(
    file,
    Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      chunk('IHDR', head),
      chunk('IDAT', deflateSync(raw, { level: 9 })),
      chunk('IEND', Buffer.alloc(0)),
    ]),
  );
}
// Rows of frames side by side
const sheet = (file, rows, zoom, back = null) => {
  const { w, h } = rows[0][0],
    across = Math.max(...rows.map((r) => r.length));
  png(
    file,
    w * across,
    h * rows.length,
    (x, y) => {
      const f = rows[Math.floor(y / h)][Math.floor(x / w)];
      return f?.pixels[(y % h) * w + (x % w)] ?? back;
    },
    zoom,
  );
};

// The frames' colors, no more than there are letters: the two closest become one, the rarer giving way
function fewer(frames) {
  const count = new Map();
  for (const f of frames) for (const c of f.pixels) if (c) count.set(c, (count.get(c) ?? 0) + 1);
  const rgb = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)),
    apart = (a, b) => Math.hypot(...rgb(a).map((v, i) => v - rgb(b)[i]));
  while (count.size > LETTERS.length) {
    const list = [...count.keys()],
      pairs = list.flatMap((a, i) => list.slice(i + 1).map((b) => [apart(a, b), a, b])),
      [, a, b] = pairs.reduce((least, p) => (p[0] < least[0] ? p : least)),
      [keep, drop] = count.get(a) >= count.get(b) ? [a, b] : [b, a];
    for (const f of frames) f.pixels = f.pixels.map((c) => (c === drop ? keep : c));
    count.set(keep, count.get(keep) + count.get(drop));
    count.delete(drop);
  }
  return [...count.keys()].sort();
}

const args = process.argv.slice(2);
if (args[0] === '--look') {
  const [, file, only, poses = 'idle.0,walk.1,castLoop.0,sit.0'] = args,
    who = only ? only.split(',') : ROLES,
    want = poses.split(',').map((p) => p.split('.'));
  sheet(
    file,
    want.map(([p, k]) => who.map((r) => frameOf(r, p, +k))),
    2,
    '#46513a',
  );
} else
  for (const role of args.length ? args : ROLES) {
    const poses = Object.fromEntries(
      Object.entries(POSES).map(([p, list]) => [p, list.map((_, k) => frameOf(role, p, k))]),
    );
    sheet(path.join(HERE, `${role}.png`), Object.values(poses), 1);
    // Every frame is cut to the box they all share, but for the bottom: a sitter's crossed legs reach lower than the soles
    const all = Object.values(poses).flat(),
      { w, h } = all[0],
      used = (test, list = all) => list.some((f) => f.pixels.some((c, n) => c && test(n % w, Math.floor(n / w))));
    let [l, r, t] = [0, w - 1, 0];
    while (!used((x) => x === l)) l++;
    while (!used((x) => x === r)) r--;
    while (!used((x, y) => y === t)) t++;
    const lowest = (list) => {
        let b = h - 1;
        while (!used((x, y) => y === b, list)) b--;
        return b;
      },
      floor = lowest(Object.entries(poses).flatMap(([p, list]) => (p === 'sit' ? [] : list))),
      seat = lowest(poses.sit);
    const colors = fewer(all);
    const words = (f, b) =>
      Array.from({ length: b - t + 1 }, (_, y) =>
        Array.from({ length: r - l + 1 }, (_, x) => {
          const c = f.pixels[(y + t) * w + x + l];
          return c ? LETTERS[colors.indexOf(c)] : '.';
        }).join(''),
      );
    const body = Object.entries(poses)
      .map(
        ([p, list]) =>
          `    ${p}: [\n${list
            .map(
              (f) =>
                `      [\n${words(f, p === 'sit' ? seat : floor)
                  .map((s) => `        '${s}',\n`)
                  .join('')}      ],\n`,
            )
            .join('')}    ],\n`,
      )
      .join('');
    fs.writeFileSync(
      path.join(PEOPLE, `${role}.js`),
      `// Made by graphics/characters/make.mjs from crew.mjs beside it; run it again rather than editing\nexport default {\n  anchor: ${FRAME.foot - l},\n  colors: [${colors.map((c) => `'${c}'`).join(', ')}],\n  poses: {\n${body}  },\n};\n`,
    );
    console.log(role, `${r - l + 1}x${floor - t + 1}`, colors.length, 'colors');
  }
