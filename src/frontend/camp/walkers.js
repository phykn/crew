import { FIRE, GROUND, RUGS, blocked } from './layout.js';
import { findPath } from './route.js';
import { CAMP, TW, iso } from './projection.js';
import { SEAT, headTop } from './figure.js';
import { apart, endOf, isFree, ringed, under } from './room.js';
import { NEWS, nextTalk } from './talk.js';
import { t } from '../lang';

// 지휘 hands work out, so assignments walk from them; its own work comes from 통역, who passes on the request
const LEAD = 'conductor';
const FRONT = 'interpreter';

const pick = (list) => list[Math.floor(Math.random() * list.length)];
// Walking, people pass each other this many tiles apart
const PASS = 1.5;
const SPEED = { stroll: 1.1, brisk: 2.6 };
// People speed up from a standstill and slow down before they stop, in tiles per second squared
const ACCEL = 6;
// Where the crew the app opens with comes in, as ground angles: 45 is the screen's bottom, 315 its right, 225 its top, 135
// its left. Spread so that nobody walks in on another's heels or over a tent, with a second more for the one who shares a gap
const LANES = [45, 330, 279, 135, 62, 345, 279, 118, 28, 0].map((deg) => (deg * Math.PI) / 180);
const comes = (i) => ({ side: LANES[i % LANES.length], delay: i * 250 + (i === 6 ? 1000 : 0) });
// Someone who sits down stays a while, in ms: at least the first, up to the two together
const SIT_FOR = [25000, 20000];
// Someone in the camp says something every two to three minutes, and is answered a moment later, in ms
const TALK = { first: 40000, every: 120000, more: 60000, answer: 1600, hold: 5000 };
// How close two people are who talk, in tiles
const EARSHOT = 4;
// News older than this is no longer talked about, in ms
const NEWS_FOR = 600000;

// How a task may end; the one who tells the user wears it as a tag, and the fire answers it once
const ENDS = { report: true, failed: true };

// Everyone in the camp, kept by team: where they stand, where they walk, and what shows over their head; `clock` is the
// time `tick` is given, so a wait set on arrival and one counted in a tick never come from two different clocks
export function createWalkers(clock = () => performance.now()) {
  const people = new Map();
  let before = null,
    shown = null,
    resting = false,
    talkAt = clock() + TALK.first,
    talked = null,
    answer = null,
    news = null,
    mood = null,
    covers = [],
    view = CAMP;

  const others = (p) => [...people.values()].filter((o) => o !== p);
  const faceFire = (p) => Math.sign(FIRE.x - p.x - (FIRE.y - p.y)) || 1;

  function findSpot(p, near, reach) {
    const all = others(p);
    for (let i = 0; i < 120; i++) {
      const a = Math.random() * Math.PI * 2,
        d = Math.sqrt(Math.random()) * (near ? reach : GROUND),
        c = near || FIRE;
      const s = { x: c.x + d * Math.cos(a), y: c.y + d * Math.sin(a) };
      if (isFree(s, all, covers)) return s;
    }
    return null;
  }

  function walk(p, to, fast, end = {}) {
    // Someone still outside comes in through their gap first
    const outside = p.entering && Math.hypot(p.x - FIRE.x, p.y - FIRE.y) > GROUND - 0.5,
      via = outside ? p.door : null,
      path = findPath(via || p, to);
    if (!path) return false;
    const pts = [...(via ? [via] : []), ...path];
    pts[pts.length - 1] = { ...pts[pts.length - 1], ...end };
    Object.assign(p, { path: pts, fast, sitting: false, waitUntil: outside ? p.waitUntil : 0 });
    return true;
  }

  // A whole person past the given screen edge, with room for their width
  const outOfSight = (pt) => {
    const f = iso(pt.x, pt.y);
    return headTop(pt) > view.y + view.h || f.y < view.y || f.x < view.x - TW || f.x > view.x + view.w + TW;
  };

  // People come and go through the gap in the trees nearest a screen edge, the bottom one unless told otherwise
  function findDoorway(side = LANES[0]) {
    for (const turn of [0, 0.3, -0.3, 0.6, -0.6, 0.9, -0.9]) {
      const a = side + turn,
        at = (d) => ({ x: FIRE.x + d * Math.cos(a), y: FIRE.y + d * Math.sin(a) }),
        gap = at(GROUND - 0.5);
      if (blocked(gap.x, gap.y)) continue;
      let d = GROUND;
      while (!outOfSight(at(d))) d += 0.5;
      return { gap, off: at(d) };
    }
    return null;
  }

  function leave(key, p) {
    const door = findDoorway();
    // Leaving is a stroll, so the 대표 sees them go
    if (!door || !walk(p, door.gap, false)) {
      people.delete(key);
      return;
    }
    p.path.push(door.off);
    Object.assign(p, { leaving: key, state: 'idle', bubble: null });
  }

  function speak(p, text, kind) {
    if (p) p.bubble = { text, kind, until: clock() + 3000 };
  }

  // Walk up to the other person, say it, and stay there: a worker then casts on that spot
  function handOff(from, to, text, kind, given = false) {
    const p = people.get(from),
      q = people.get(to);
    if (!p || !q || p === q) return;
    const at = endOf(q),
      all = others(p).filter((o) => o !== q),
      // A step right and back on the ground is a step straight to the right on the screen, so the two stand side by side
      near = p.x - p.y > at.x - at.y ? 1 : -1,
      beside = [near, -near].flatMap((s) => [
        { x: at.x + s * 0.95, y: at.y - s * 0.95 },
        { x: at.x + s * 1.25, y: at.y - s * 0.65 },
        { x: at.x + s * 0.65, y: at.y - s * 1.25 },
      ]),
      open = beside.filter((s) => !blocked(s.x, s.y));
    const end = { wait: 2500, say: { text, kind, to: given ? to : null } };
    for (const s of [...open.filter((s) => isFree(s, all, covers)), ...open]) if (walk(p, s, true, end)) return;
  }

  const sitWhile = (now) => now + SIT_FOR[0] + Math.random() * SIT_FOR[1];

  // Someone who starts to work, or to wait on the user, does it where they are, unless that is on top of another at it or
  // in front of the fire; whoever stands about in their ring makes room
  function settle(p) {
    p.sitting = false;
    if (!p.fast) p.path = [];
    if (p.bubble?.kind === 'idle') p.bubble = null;
    const stay = others(p).filter(ringed),
      room = (s) =>
        isFree(
          s,
          stay,
          covers,
          RUGS.some((r) => r.x === s.x && r.y === s.y),
        );
    if (!p.path.length && !room(p)) {
      const s = findSpot(p, p, 4);
      if (s) walk(p, s, true);
    }
    if (resting) return;
    for (const o of others(p)) {
      if (o.state !== 'idle' || o.path.length || o.leaving || apart(endOf(p), o, 58)) continue;
      const s = findSpot(o, o, 5) ?? findSpot(o);
      if (s) walk(o, s, false);
    }
  }

  // Two people with nothing to do turn to each other, and the second answers the first
  function talk(now) {
    const free = [...people.values()].filter(
      (p) => p.state === 'idle' && !p.path.length && !p.leaving && !p.room.ended,
    );
    const pairs = free.flatMap((p) =>
      free.filter((q) => q !== p && Math.hypot(q.x - p.x, q.y - p.y) < EARSHOT).map((q) => [p, q]),
    );
    if (!pairs.length) return;
    const [p, q] = pick(pairs),
      fresh = news && now - news.at < NEWS_FOR ? news.scene : null,
      right = iso(q.x, q.y).x > iso(p.x, p.y).x ? 1 : -1;
    talked = nextTalk(new Date().getHours(), talked, fresh);
    news = null;
    speak(p, t(talked), 'idle');
    answer = { q, text: t(`${talked}.re`), at: now + TALK.answer };
    [p.facing, q.facing] = [right, -right];
    // Neither walks off mid-talk
    for (const o of [p, q]) o.nextIdle = Math.max(o.nextIdle, now + TALK.hold);
    talkAt = now + TALK.every + Math.random() * TALK.more;
  }

  function idle(p, now) {
    // Long enough that only one or two of ten walk at a time, and seldom in each other's way
    p.nextIdle = now + 9000 + Math.random() * 17000;
    if (resting) return;
    // A sitter does nothing for a moment's whim: they stay on, or get up and go somewhere else
    // When a sitter's while is up, the chance they stay on for another
    if (p.sitting && Math.random() < 0.4) return void (p.nextIdle = sitWhile(now));
    const roll = p.sitting ? 1 : Math.random();
    if (roll < 0.25) {
      p.facing = -p.facing;
      return;
    }
    if (roll < 0.5) {
      // Sitting is on a free rug by the fire, facing it
      const all = others(p),
        rugs = RUGS.filter((r) => isFree(r, all, covers, true));
      if (rugs.length && walk(p, pick(rugs), false, { sit: true })) return;
    }
    const s = findSpot(p, Math.random() < 0.6 ? p : null, 4);
    if (s) walk(p, s, false);
  }

  // Someone in the way is passed on their open side; where both sides are blocked the walker goes straight on, so nobody is ever stuck
  function steer(p, ux, uy, d) {
    const o = others(p).find((o) => {
      const ox = o.x - p.x,
        oy = o.y - p.y,
        along = ox * ux + oy * uy;
      // How far ahead, in tiles, a walker looks for someone to step around
      return along > 0 && along < Math.min(1.2, d) && Math.abs(ox * uy - oy * ux) < PASS / 2;
    });
    if (!o) return [ux, uy];
    const away = Math.sign((o.x - p.x) * uy - (o.y - p.y) * ux) || 1;
    for (const side of [away, -away]) {
      const vx = ux - side * uy,
        vy = uy + side * ux,
        n = Math.hypot(vx, vy);
      if (!blocked(p.x + (vx / n) * 0.3, p.y + (vy / n) * 0.3)) return [vx / n, vy / n];
    }
    return [ux, uy];
  }

  function step(p, now, dt) {
    if (p.state === 'idle' && !p.path.length && !(p.waitUntil > now) && now > p.nextIdle) idle(p, now);
    const q = p.path[0];
    p.moving = false;
    if (!q || p.waitUntil > now) return void (p.speed = 0);
    const dx = q.x - p.x,
      dy = q.y - p.y,
      d = Math.hypot(dx, dy);
    // Slow enough to stop where the path ends, or where the walker is to wait; a little speed is kept so they always arrive
    let left = d;
    for (let i = 1, at = q; i < p.path.length && !at.wait; i++) {
      left += Math.hypot(p.path[i].x - at.x, p.path[i].y - at.y);
      at = p.path[i];
    }
    p.speed = Math.min(
      p.fast ? SPEED.brisk : SPEED.stroll,
      (p.speed ?? 0) + ACCEL * dt,
      Math.sqrt(2 * ACCEL * left) + 0.3,
    );
    const move = p.speed * dt;
    // dx - dy is left-right on the isometric screen
    if (Math.abs(dx - dy) > 0.05) p.facing = Math.sign(dx - dy);
    if (d > move) {
      const [sx, sy] = steer(p, dx / d, dy / d, d);
      p.x += sx * move;
      p.y += sy * move;
      p.moving = true;
      return;
    }
    Object.assign(p, { x: q.x, y: q.y });
    p.path.shift();
    if (q.wait) p.waitUntil = now + q.wait;
    // Work already over by the time its giver arrives is not handed out any more
    if (q.say && (!q.say.to || people.get(q.say.to)?.room.step)) speak(p, q.say.text, q.say.kind);
    if (p.leaving && !p.path.length) people.delete(p.leaving);
    if (!p.path.length) p.entering = false;
    // The while starts when they sit, not when they set off, so nobody gets up the moment they arrive
    if (q.sit && !p.path.length) Object.assign(p, { sitting: true, facing: faceFire(p), nextIdle: sitWhile(now) });
  }

  function add(member, entering, key = member.team, side = LANES[0], delay = 0) {
    const p = {
      room: member,
      x: FIRE.x,
      y: FIRE.y,
      path: [],
      facing: 1,
      state: null,
      nextIdle: clock() + Math.random() * 6000,
    };
    people.set(key, p);
    // Anyone arriving walks in from out of sight, briskly so work never waits on them
    const door = entering && findDoorway(side),
      s = findSpot(p),
      inside = door && s && findPath(door.gap, s);
    Object.assign(p, inside ? door.off : s || {});
    if (inside)
      Object.assign(p, {
        path: [door.gap, ...inside],
        door: door.gap,
        fast: true,
        entering: true,
        waitUntil: clock() + delay,
      });
    p.facing = faceFire(p);
    return p;
  }

  return {
    people,
    tick(now, dt) {
      for (const p of people.values()) step(p, now, dt);
      if (answer && now >= answer.at) {
        if (answer.q.state === 'idle') speak(answer.q, answer.text, 'idle');
        answer = null;
      }
      if (now > talkAt && !resting) talk(now);
    },
    // How the last task ended, for as long as the fire shows it
    get mood() {
      return mood;
    },
    fitView(v) {
      view = v;
    },
    // What floats over the camp, such as the legend: nobody stops under it, and whoever it comes to lie over steps out
    cover(rects) {
      covers = rects;
      for (const p of people.values()) {
        if (p.leaving || (p.path.length && !p.entering) || !under(endOf(p), covers)) continue;
        const s = findSpot(p, endOf(p), 5) ?? findSpot(p);
        if (s) walk(p, s, p.entering || p.state !== 'idle');
      }
    },
    // Whether the user asked for less motion: the crew is there from the start and nobody strolls, so the only walks left
    // say that someone was given work, came, or went
    rest(on) {
      resting = on;
    },

    // The first crew only records what the page found, so history does not replay as news
    applyStaff(staff) {
      // The window has no crew until a project loads; that empty list is not the crew the page found
      if (before === null && !staff.length) return;
      const now = clock();
      const here = (team) => staff.some((s) => s.team === team);
      // A temp whose mission ended, or someone let go, walks out instead of vanishing
      for (const [team, p] of people) if (!p.leaving && !here(team)) leave(team, p);
      // The crew the app opens with walks in from all around; anyone hired later comes from the bottom
      const first = before === null;
      staff.forEach((s, i) => {
        const { side, delay } = comes(first ? i : 0);
        if (!people.has(s.team)) add(s, !(first && resting), s.team, side, delay);
      });
      for (const s of staff) {
        // People are kept by team, so a renamed employee keeps walking where they were and only their name tag changes
        const p = people.get(s.team),
          was = before?.[s.team];
        // Hired back on the way out, they simply stay
        if (p.leaving) Object.assign(p, { leaving: null, path: [] });
        p.room = s;
        // A copy, such as conductor-5-judge, takes its work from whoever its original would
        const base = s.team.split('-')[0];
        const from = base === LEAD ? FRONT : LEAD;
        const old = p.state;
        p.state = s.state;
        if (ringed(p) && !ringed({ state: old })) settle(p);
        // A step is handed out once and finished once, however often its worker stops to wait for the user
        if (before && here(from) && base !== FRONT && s.step && !was)
          handOff(from, s.team, t('camp.handOff', { name: s.name }), 'work', true);
        if (before && was && !s.step && s.done) p.checkUntil = now + 3000;
      }
      before = Object.fromEntries(staff.map((s) => [s.team, !!s.step]));
    },

    // Only lines newer than the first call act, so a camp opened late replays nothing; a fresh log, such as another session's, starts over
    applyLog(log, fresh = false) {
      if (fresh) {
        shown = null;
        // Who works there now is where it starts, not news to hand out; nobody already here walks in again
        before = null;
        // Nor is it for the fire, or for the crew to talk about
        [mood, news] = [null, null];
      }
      if (shown !== null)
        for (const line of log.filter((l) => l.id > shown)) {
          if (line.scene in ENDS) mood = resting ? null : { kind: line.scene, at: clock() };
          else if (line.to) handOff(line.who, line.to, line.text, line.kind);
          else speak(people.get(line.who), line.text, line.kind);
          if (line.scene in NEWS) news = { scene: line.scene, at: clock() };
        }
      shown = log.length ? Math.max(shown ?? 0, ...log.map((l) => l.id)) : (shown ?? 0);
    },

    // The person drawn at a point on the camp, the one in front where two overlap
    at(x, y) {
      let found = null;
      for (const [key, p] of people) {
        const f = iso(p.x, p.y);
        if (Math.abs(x - f.x) >= 14 || y >= f.y + (p.sitting ? SEAT : 4) || y <= headTop(p)) continue;
        if (!found || p.x + p.y > found.p.x + found.p.y) found = { key, p };
      }
      return found?.key ?? null;
    },
  };
}
