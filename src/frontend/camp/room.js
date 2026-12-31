import { FIRE, RUGS, TORCHES, blocked } from './layout.js';
import { iso } from './projection.js';

// Two people read apart when their pictures do, not when their feet do: this far across or this far down the screen, in
// scene units, and farther from someone at work or waiting, whose ring lies on the ground round them and whose tag would
// cover whoever stands right behind
const ROOM = { wide: 32, tall: 46 },
  RINGED = { wide: 58, tall: 70 };
export const apart = (a, b, ring = false) => {
  const { wide, tall } = ring ? RINGED : ROOM,
    f = iso(a.x, a.y),
    g = iso(b.x, b.y);
  return Math.abs(f.x - g.x) > wide || Math.abs(f.y - g.y) > tall;
};
export const ringed = (p) => p.state === 'working' || p.state === 'waiting';
// Where someone is headed is where they will stand
export const endOf = (p) => (p.path.length ? p.path[p.path.length - 1] : p);

// How far a person's picture reaches over what they stand in front of: the flame, a rug's sitter, a torch's own flame
// at the height of a face
export function hides(s) {
  const f = iso(s.x, s.y),
    from = (o) => {
      const g = iso(o.x, o.y);
      return { across: Math.abs(f.x - g.x), down: f.y - g.y };
    };
  const fire = from(FIRE);
  if (fire.across < 24 && fire.down > 0 && fire.down < 58) return true;
  if (RUGS.map(from).some((r) => r.across < 26 && r.down > -24 && r.down < 52)) return true;
  return TORCHES.map(from).some((t) => t.across < 18 && t.down < 0 && t.down > -60);
}

// Under something that floats over the camp, such as the legend, nobody could be seen
export function under(s, covers) {
  const f = iso(s.x, s.y);
  return covers.some((c) => f.x > c.l - 10 && f.x < c.r + 10 && f.y - 52 < c.b && f.y > c.t);
}

// Whether someone may stop at a spot, with everyone else where they are or are headed and `covers` over the camp; a rug
// is a seat, not in anyone's way
export const isFree = (s, others, covers = [], seat = false) =>
  !blocked(s.x, s.y) && !under(s, covers) && (seat || !hides(s)) && others.every((o) => apart(endOf(o), s, ringed(o)));
