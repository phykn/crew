// Draws a person from round solids: a ray per pixel finds the nearest solid, the light picks one of its material's few
// shades, and the face is stamped on in whole pixels, so every pose is the same body and reads as pixel art

// The person looks to the screen's left, turned this far from the viewer, who looks down on them a little
const YAW = (33 * Math.PI) / 180,
  PITCH = (17 * Math.PI) / 180;
const [sy, cy, sp, cp] = [Math.sin(YAW), Math.cos(YAW), Math.sin(PITCH), Math.cos(PITCH)];
// Picture pixels to a unit of the model
const SCALE = 1.17;

// A point of the model on the screen: right, up, and toward the viewer
export const project = ([x, y, z]) => {
  const c = y * cy + x * sy;
  return [(x * cy - y * sy) * SCALE, (z * cp - c * sp) * SCALE, c * cp + z * sp];
};
// The model's own axes for the screen's right, up, and toward the viewer
const RIGHT = [cy, -sy, 0],
  UP = [-sy * sp, -cy * sp, cp],
  NEAR = [sy * cp, cy * cp, sp];
const LIGHT = (() => {
  const v = [0, 1, 2].map((a) => -0.5 * RIGHT[a] + 0.72 * UP[a] + 0.55 * NEAR[a]),
    n = Math.hypot(...v);
  return v.map((c) => c / n);
})();

// Solids: each gives how far a point lies outside it
export const ball = (cx, cy, cz, rx, ry = rx, rz = rx) => {
  const least = Math.min(rx, ry, rz);
  return (x, y, z) => {
    const a = (x - cx) / rx,
      b = (y - cy) / ry,
      c = (z - cz) / rz,
      k = Math.sqrt(a * a + b * b + c * c);
    if (rx === ry && ry === rz) return (k - 1) * rx;
    const g = Math.sqrt((a / rx) ** 2 + (b / ry) ** 2 + (c / rz) ** 2);
    return g ? (k * (k - 1)) / g : -least;
  };
};
// From a to b, its radius going from ra to rb
export const limb = ([ax, ay, az], [bx, by, bz], ra, rb = ra) => {
  const [dx, dy, dz] = [bx - ax, by - ay, bz - az],
    ll = dx * dx + dy * dy + dz * dz || 1;
  return (x, y, z) => {
    const px = x - ax,
      py = y - ay,
      pz = z - az,
      t = Math.max(0, Math.min(1, (px * dx + py * dy + pz * dz) / ll));
    return (Math.hypot(px - dx * t, py - dy * t, pz - dz * t) - ra - (rb - ra) * t) * 0.85;
  };
};
// A limb pressed flat toward or away from the viewer's side of the model, such as an ear or a feather
export const blade = (a, b, ra, rb, flat = 0.45) => {
  const f = limb([a[0], a[1] / flat, a[2]], [b[0], b[1] / flat, b[2]], ra, rb);
  return (x, y, z) => f(x, y / flat, z) * flat;
};
// A ring lying level, for collars, brims, and scarves
export const ring =
  (cx, cy, cz, R, r, high = r) =>
  (x, y, z) =>
    (Math.hypot(Math.hypot(x - cx, y - cy) - R, ((z - cz) * r) / high) - r) * Math.min(1, high / r);
// A ring standing up and facing forward, for a lens
export const hoop = (cx, cy, cz, R, r) => (x, y, z) => Math.hypot(Math.hypot(x - cx, z - cz) - R, y - cy) - r;
// Several solids as one, their joins smoothed over k units
export const blend =
  (k, ...fs) =>
  (x, y, z) => {
    let d = fs[0](x, y, z);
    for (let i = 1; i < fs.length; i++) {
      const e = fs[i](x, y, z),
        h = Math.max(k - Math.abs(d - e), 0) / k;
      d = Math.min(d, e) - (h * h * k) / 4;
    }
    return d;
  };

// Turns points about a pivot: nod (forward), tilt (sideways), and turn, in degrees; `undo` goes back
export function joint([px, py, pz], { nod = 0, tilt = 0, turn = 0, move = [0, 0, 0] } = {}) {
  const [a, b, c] = [nod, tilt, turn].map((d) => (d * Math.PI) / 180),
    [sa, ca, sb, cb, sc, cc] = [Math.sin(a), Math.cos(a), Math.sin(b), Math.cos(b), Math.sin(c), Math.cos(c)];
  const go = ([x, y, z]) => {
    [x, y, z] = [x - px, y - py, z - pz];
    [y, z] = [y * ca + z * sa, z * ca - y * sa];
    [x, z] = [x * cb + z * sb, z * cb - x * sb];
    [x, y] = [x * cc - y * sc, y * cc + x * sc];
    return [x + px + move[0], y + py + move[1], z + pz + move[2]];
  };
  const undo = (x, y, z) => {
    [x, y, z] = [x - px - move[0], y - py - move[1], z - pz - move[2]];
    [x, y] = [x * cc + y * sc, y * cc - x * sc];
    [x, z] = [x * cb - z * sb, z * cb + x * sb];
    [y, z] = [y * ca - z * sa, z * ca + y * sa];
    return [x + px, y + py, z + pz];
  };
  return { go, undo };
}

const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const mix = (a, b, f) => {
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
// A color's shades from outline to light: shade leans to violet and light to straw, as things look by a fire at night;
// what is nearly white already has no lighter shade
const ramps = new Map();
const ramp = (c) => {
  if (!ramps.has(c))
    ramps.set(c, [
      mix(c, '#1d0f1c', 0.8),
      mix(c, '#3a1c44', 0.5),
      mix(c, '#4f2b52', 0.24),
      c,
      Math.min(...rgb(c)) > 200 ? c : mix(c, '#fff3cf', 0.4),
    ]);
  return ramps.get(c);
};

// parts: [{ d, color, at?, glow?, soft? }], color a hex or (x, y, z) => hex in the part's own place, `at` the joint it
// hangs from; stamps: [{ on, at, rows, key }], pixels laid over the picture where the point `on` shows
export function draw(parts, stamps, { w, h, foot }) {
  const joints = [...new Set(parts.map((p) => p.at ?? null))],
    groups = joints.map((j) => ({ j, parts: parts.filter((p) => (p.at ?? null) === j) }));
  const near = (x, y, z) => {
    let best = Infinity,
      hit = null;
    for (const { j, parts } of groups) {
      const q = j ? j.undo(x, y, z) : null;
      for (const p of parts) {
        const d = q ? p.d(q[0], q[1], q[2]) : p.d(x, y, z);
        if (d < best) [best, hit] = [d, p];
      }
    }
    return [best, hit];
  };
  const cast = (u, v) => {
    const o = [0, 1, 2].map((a) => (RIGHT[a] * u + UP[a] * v) / SCALE);
    for (let s = 60, n = 0; s > -60 && n < 90; n++) {
      const x = o[0] + NEAR[0] * s,
        y = o[1] + NEAR[1] * s,
        z = o[2] + NEAR[2] * s,
        [d, part] = near(x, y, z);
      if (d < 0.06) {
        const e = 0.12,
          f = (a, b, c) => near(a, b, c)[0],
          g = [f(x + e, y, z) - f(x - e, y, z), f(x, y + e, z) - f(x, y - e, z), f(x, y, z + e) - f(x, y, z - e)],
          k = Math.hypot(...g) || 1,
          n = g.map((c) => c / k),
          own = part.at ? part.at.undo(x, y, z) : [x, y, z],
          color = typeof part.color === 'string' ? part.color : part.color(...own);
        let lit = n[0] * LIGHT[0] + n[1] * LIGHT[1] + n[2] * LIGHT[2];
        // What stands between here and the light, such as the head over the chest, throws its shade
        for (let t = 1.2, i = 0; lit > 0.1 && i < 24 && t < 26; i++) {
          const [q] = near(...[x, y, z].map((c, a) => c + n[a] * 0.6 + LIGHT[a] * t));
          if (q < 0.1) lit = Math.min(lit, 0.05);
          t += Math.max(q, 0.5);
        }
        const tone = part.glow ? 4 : lit > (part.shine ?? 0.86) ? 4 : lit > 0.24 ? 3 : lit > -0.25 ? 2 : 1;
        return { s, part, tone, color };
      }
      s -= Math.max(d, 0.05);
    }
    return null;
  };

  // Four rays a pixel, the picture taking what most of them see
  const cells = [];
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) {
      const seen = [0.25, 0.75]
        .flatMap((a) => [0.25, 0.75].map((b) => cast(i + a - foot, h - j - b - 4)))
        .filter(Boolean);
      if (seen.length < 2) {
        cells.push(null);
        continue;
      }
      const votes = new Map();
      for (const c of seen) {
        const k = c.color + c.tone;
        votes.set(k, [...(votes.get(k) ?? []), c]);
      }
      const most = [...votes.values()].sort((a, b) => b.length - a.length)[0];
      cells.push({ ...most[0], s: Math.max(...most.map((c) => c.s)) });
    }
  const at = (i, j) => (i >= 0 && j >= 0 && i < w && j < h ? cells[j * w + i] : null);
  const out = cells.map((c, n) => {
    if (!c) return null;
    const i = n % w,
      j = (n - i) / w,
      round = [at(i - 1, j), at(i + 1, j), at(i, j - 1), at(i, j + 1)];
    // The outline is the material's own darkest, and a solid falls a shade darker beside one that stands before it
    if (round.some((r) => !r)) return ramp(c.color)[c.part.glow ? 2 : 0];
    const gap = Math.max(...round.map((r) => (r.part !== c.part ? r.s - c.s : 0)));
    const tone = c.part.glow ? c.tone : gap > 5 ? 0 : gap > 1.6 ? Math.max(1, c.tone - 1) : c.tone;
    return ramp(c.color)[tone];
  });
  for (const { on, at: j, rows, key, over } of stamps) {
    const [u, v] = project(j ? j.go(on) : on),
      x0 = Math.round(u + foot - rows[0].length / 2),
      y0 = Math.round(h - 4 - v - rows.length / 2);
    rows.forEach((row, y) =>
      [...row].forEach((ch, x) => {
        const n = (y0 + y) * w + x0 + x,
          c = at(x0 + x, y0 + y);
        // A hand or a prop held before the face hides what is stamped there
        if (ch === '.' || !c || (c.part.at !== j && !over)) return;
        out[n] = key[ch];
      }),
    );
  }
  return { w, h, pixels: out };
}
