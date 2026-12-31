// Draws a person as pixel art from flat shapes laid one over another: every shape is tested at the middle of each pixel,
// so a curve steps evenly and both sides of a head match, and lines are put where shapes meet, never where a light falls

// Shapes: each says whether a point lies in it. x runs right from the person's middle, y up from the soles
export const oval =
  (cx, cy, rx, ry = rx, p = 2) =>
  (x, y) =>
    Math.abs((x - cx) / rx) ** p + Math.abs((y - cy) / ry) ** p <= 1;
export const poly =
  (...pts) =>
  (x, y) => {
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [ax, ay] = pts[i],
        [bx, by] = pts[j];
      if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
    }
    return inside;
  };
// A round-ended stroke through points [x, y, radius]
export const stroke =
  (...pts) =>
  (x, y) =>
    pts.slice(1).some(([bx, by, br], i) => {
      const [ax, ay, ar] = pts[i],
        l = (bx - ax) ** 2 + (by - ay) ** 2 || 1,
        t = Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / l));
      return Math.hypot(x - ax - (bx - ax) * t, y - ay - (by - ay) * t) <= ar + (br - ar) * t;
    });
export const any =
  (...list) =>
  (x, y) =>
    list.some((f) => f(x, y));
export const both =
  (...list) =>
  (x, y) =>
    list.every((f) => f(x, y));
export const not = (f) => (x, y) => !f(x, y);
export const mirror = (f) => (x, y) => f(-x, y);
export const shift = (f, dx, dy) => (x, y) => f(x - dx, y - dy);

const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
export const mix = (a, b, f) => {
  const [p, q] = [rgb(a), rgb(b)];
  return (
    '#' +
    p
      .map((v, i) =>
        Math.round(v + (q[i] - v) * f)
          .toString(16)
          .padStart(2, '0'),
      )
      .join('')
  );
};
const kept = new Map();
const tone = (c, to, f) => {
  const k = c + to + f;
  if (!kept.has(k)) kept.set(k, mix(c, to, f));
  return kept.get(k);
};
export const shaded = (c) => tone(c, '#4a3358', 0.24);
const inked = (c) => tone(c, '#2a1826', 0.6);
const outlined = (c) => tone(c, '#1f1220', 0.8);

// layers: [{ in, color, marks?, shade?, flat? }] from back to front. `marks` are [shape, color] laid inside the shape, the
// last one winning; `shade` is the shape its one darker tone fills; a `flat` layer draws no line on what is under it.
// stamps: [{ x, y, rows, key }] are whole pixels, x and y their top left, laid only on the person
export function draw(layers, stamps, { w, h, foot, base }) {
  const own = Array.from({ length: w * h }, () => -1),
    fill = Array.from({ length: w * h }, () => null);
  layers.forEach((l, n) => {
    for (let j = 0; j < h; j++)
      for (let i = 0; i < w; i++) {
        const x = i + 0.5 - foot,
          y = h - base - j - 0.5;
        if (!l.in(x, y)) continue;
        let c = l.color;
        for (const [f, m] of l.marks ?? []) if (f(x, y)) c = m;
        if (l.shade?.(x, y)) c = shaded(c);
        own[j * w + i] = n;
        fill[j * w + i] = c;
      }
  });
  const near = (n) => [n % w ? n - 1 : -1, n % w < w - 1 ? n + 1 : -1, n - w, n + w].filter((k) => k >= 0 && k < w * h);
  const out = fill.map((c, n) => {
    if (c) {
      // What lies under a shape is inked along the shape's edge
      const over = near(n).some((k) => own[k] > own[n] && !layers[own[k]].flat);
      return over ? inked(c) : c;
    }
    const by = near(n).filter((k) => fill[k]);
    if (!by.length) return null;
    // The outline takes the darkest of what it goes round, so it does not flicker between two colors
    return outlined(fill[by.sort((a, b) => rgb(fill[a])[0] - rgb(fill[b])[0])[0]]);
  });
  for (const { x, y, rows, key } of stamps)
    rows.forEach((row, j) =>
      [...row].forEach((ch, i) => {
        const n = (h - base - y + j) * w + foot + x + i;
        if (ch !== '.' && fill[n]) out[n] = key[ch];
      }),
    );
  return { w, h, pixels: out };
}
