import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { FIRE, GROUND, RUGS, TORCHES, blocked } from '../../src/frontend/camp/layout.js';
import { iso } from '../../src/frontend/camp/projection.js';
import { createWalkers } from '../../src/frontend/camp/walkers.js';
import { smallTalk } from '../../src/frontend/camp/talk.js';
import { EN } from '../../src/frontend/en';
import { KO } from '../../src/frontend/ko';

// The same whims every run, so a stroll that happens to bring nobody near anyone cannot fail the test by chance
function seeded(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

beforeEach(() => {
  vi.spyOn(Math, 'random').mockImplementation(seeded(1));
});
afterEach(() => {
  vi.restoreAllMocks();
});

test('idle members stroll only on open ground and chat among themselves without touching the record', () => {
  let now = 0;
  const w = createWalkers(() => now);
  w.applyStaff(
    ['a', 'b', 'c', 'd', 'e', 'f'].map((k) => ({
      team: k,
      name: k,
      color: '#fff',
      look: ['hair', 'vest', 'boots'],
      state: 'idle',
    })),
  );
  let moved = 0,
    chats = 0;
  const start = [...w.people.values()].map((p) => [p.x, p.y]);
  for (let i = 0; i < 6000; i++) {
    now += 50;
    w.tick(now, 0.05);
    for (const p of w.people.values()) {
      // Standing and sitting points are never inside a prop, the fire, or past the trodden ground
      if (!p.moving && !p.entering) expect(blocked(p.x, p.y)).toBe(false);
      if (p.bubble?.kind === 'idle') chats++;
    }
  }
  [...w.people.values()].forEach((p, i) => (moved += Number(Math.hypot(p.x - start[i][0], p.y - start[i][1]) > 0.5)));
  expect(moved).toBeGreaterThan(0);
  expect(chats).toBeGreaterThan(0);
});

test('small talk follows the hour: breakfast in the morning, no lunch plans at midnight', () => {
  expect(smallTalk(8)).toContain('camp.morning1');
  expect(smallTalk(13)).toContain('camp.day1');
  expect(smallTalk(0)).toContain('camp.night1');
  expect(smallTalk(0).join()).not.toContain('camp.day');
});

test('the crew the app opens with walks in from out of sight on every side, even after the empty list before it', () => {
  const w = createWalkers(() => 0);
  const crew = ['a', 'b', 'c', 'd'].map((k) => ({
    team: k,
    name: k,
    color: '#fff',
    look: ['hair', 'vest', 'boots'],
    state: 'idle',
  }));
  w.applyStaff([]);
  w.applyStaff(crew);
  const people = [...w.people.values()];
  // Everyone starts past the trees and has a way in
  expect(people.every((p) => p.path.length > 0 && Math.hypot(p.x - FIRE.x, p.y - FIRE.y) > GROUND)).toBe(true);
  // Screen right-left is x - y and down-up is x + y; the four starts lie off more than two edges
  const edge = (p: { x: number; y: number }) => {
    const sx = p.x - FIRE.x - (p.y - FIRE.y),
      sy = p.x - FIRE.x + (p.y - FIRE.y);
    return Math.abs(sx) > Math.abs(sy) ? Math.sign(sx) : 2 * Math.sign(sy);
  };
  expect(new Set(people.map(edge)).size).toBeGreaterThan(2);
  // Someone hired afterwards walks in too
  w.applyStaff([...crew, { ...crew[0], team: 'e', name: 'e' }]);
  expect(w.people.get('e')!.path.length).toBeGreaterThan(0);
});

test("another session's log is a fresh baseline: none of its history plays as a scene", () => {
  const w = createWalkers(() => 0);
  w.applyStaff([{ team: 'a', name: 'a', color: '#fff', look: ['hair', 'vest', 'boots'], state: 'idle' }]);
  w.applyLog([{ id: 1, who: 'a', text: '완료', kind: 'work' }]);
  w.applyLog([{ id: 9, who: 'a', text: '수정 요청', kind: 'rework' }], true);
  expect(w.people.get('a')!.bubble).toBeFalsy();
  // Lines that come after the switch still play
  w.applyLog([
    { id: 9, who: 'a', text: '수정 요청', kind: 'rework' },
    { id: 10, who: 'a', text: '실패', kind: 'rework' },
  ]);
  expect(w.people.get('a')!.bubble?.text).toBe('실패');
});

test('a walker speeds up from a standstill and slows down before stopping, instead of starting and stopping at full pace', () => {
  let now = 0;
  const w = createWalkers(() => now);
  w.applyStaff([{ team: 'a', name: 'a', color: '#fff', look: ['hair', 'vest', 'boots'], state: 'idle' }]);
  const p = w.people.get('a');
  Object.assign(p, {
    x: FIRE.x + 2,
    y: FIRE.y - 3,
    path: [{ x: FIRE.x + 6, y: FIRE.y - 3 }],
    fast: true,
    nextIdle: Infinity,
    speed: 0,
  });
  const paces: number[] = [];
  for (let last = p.x; p.path.length && now < 5000; now += 20) {
    w.tick(now, 0.02);
    paces.push((p.x - last) / 0.02);
    last = p.x;
  }
  expect(p.path).toEqual([]);
  expect(paces[0]).toBeLessThan(1);
  expect(Math.max(...paces)).toBeCloseTo(2.6, 5);
  expect(paces.at(-2)!).toBeLessThan(1.5);
});

test('an idle sitter sits on a rug and stays a while instead of getting up the moment they arrive', () => {
  let now = 0;
  const w = createWalkers(() => now);
  w.applyStaff([{ team: 'a', name: 'a', color: '#fff', look: ['hair', 'vest', 'boots'], state: 'idle' }]);
  const p = w.people.get('a'),
    rug = RUGS[0];
  // Every whim says get up and go, so only the while kept from sitting down holds them
  vi.spyOn(Math, 'random').mockReturnValue(0.9);
  // Set off long before sitting, so a while counted from setting off would already be over on arrival
  Object.assign(p, { x: rug.x + 3, y: rug.y, entering: false, path: [{ ...rug, sit: true }], nextIdle: 0, speed: 0 });
  let sat = -1;
  for (; now < 60000; now += 50) {
    w.tick(now, 0.05);
    if (p.sitting && sat < 0) sat = now;
    if (sat >= 0 && !p.sitting) break;
  }
  expect(sat).toBeGreaterThan(0);
  expect(now - sat).toBeGreaterThanOrEqual(25000);
});

test('asked for less motion, the crew stands in the camp from the start and nobody strolls, but work is still handed over', () => {
  let now = 0;
  const w = createWalkers(() => now);
  const crew = (state: string) =>
    ['interpreter', 'coder', 'writer'].map((team) => ({ team, name: team, role: team, color: '#fff', state }));
  w.rest(true);
  w.applyStaff(crew('idle'));
  const spots = () => [...w.people.values()].map((p) => [p.x, p.y]);
  const start = spots();
  for (let i = 0; i < 2400; i++) w.tick((now += 50), 0.05);
  expect(spots()).toEqual(start);
  w.applyStaff(crew('idle').map((s) => (s.team === 'coder' ? { ...s, state: 'working', step: true } : s)));
  expect(w.people.get('interpreter').path.length).toBeGreaterThan(0);
});

const KEYS = [
  'interpreter',
  'conductor',
  'researcher',
  'coder',
  'writer',
  'reviewer',
  'proofreader',
  'tester',
  'images',
  'librarian',
];
type Now = { state?: string; step?: boolean; done?: boolean };
const crew = (now: Record<string, Now> = {}) =>
  KEYS.map((team) => ({
    team,
    name: team,
    role: team,
    color: '#fff',
    state: 'idle',
    step: false,
    done: true,
    ...now[team],
  }));
const working = { state: 'working', step: true };
// A camp on a clock of its own, run for so many seconds
function camp(first = crew()) {
  let now = 0;
  const c = {
    get now() {
      return now;
    },
    w: createWalkers(() => now),
    run(seconds: number, each = () => {}) {
      for (let i = 0; i < seconds * 20; i++) {
        c.w.tick((now += 50), 0.05);
        each();
      }
    },
    at: (key: string) => c.w.people.get(key),
  };
  c.w.applyStaff(first);
  return c;
}

test('two people at rest never stand on each other, nor before the fire, however long the crew strolls and works', () => {
  const c = camp();
  c.run(15);
  const resting = () => [...c.w.people.values()].filter((p) => !p.path.length);
  const bad = { piled: 0, fire: 0 };
  const look = () => {
    const at = resting().map((p) => iso(p.x, p.y)),
      fire = iso(FIRE.x, FIRE.y);
    for (const [i, a] of at.entries()) {
      if (Math.abs(a.x - fire.x) < 23 && a.y > fire.y && a.y < fire.y + 57) bad.fire++;
      for (const b of at.slice(i + 1)) if (Math.abs(a.x - b.x) < 14 && Math.abs(a.y - b.y) < 40) bad.piled++;
    }
  };
  c.run(180, look);
  expect(bad).toEqual({ piled: 0, fire: 0 });
  // Whoever stood about beside someone who starts to work makes room for the ring
  for (const key of ['coder', 'tester', 'writer']) {
    c.w.applyStaff(crew({ [key]: working }));
    c.run(20);
    const p = iso(c.at(key).x, c.at(key).y);
    const near = resting().filter((o) => {
      const f = iso(o.x, o.y);
      return o !== c.at(key) && Math.abs(f.x - p.x) < 20 && Math.abs(f.y - p.y) < 11;
    });
    expect(near).toEqual([]);
  }
});

test('nobody stops under what floats over the camp', () => {
  const c = camp();
  c.run(20);
  const board = { l: 200, r: 360, t: 100, b: 260 };
  c.w.cover([board]);
  // Whoever was headed under it goes elsewhere, and whoever stood there steps out
  c.run(30);
  let under = 0;
  c.run(100, () => {
    for (const p of c.w.people.values()) {
      const f = iso(p.x, p.y);
      if (!p.path.length && f.x < board.r && f.y - 26 < board.b) under++;
    }
  });
  expect(under).toBe(0);
});

test('answering a card replays neither the assignment nor a check mark; the end of the step brings the mark', () => {
  const c = camp();
  c.run(15);
  const giver = () => c.at('interpreter').path.some((q: { say?: unknown }) => q.say);
  c.w.applyStaff(crew({ coder: working }));
  expect(giver()).toBe(true);
  c.run(15);
  c.w.applyStaff(crew({ coder: { state: 'waiting', step: true }, interpreter: { state: 'waiting' } }));
  c.run(5);
  c.w.applyStaff(crew({ coder: working }));
  expect(giver()).toBe(false);
  expect(c.at('coder').checkUntil).toBeUndefined();
  expect(c.at('interpreter').checkUntil).toBeUndefined();
  c.w.applyStaff(crew());
  expect(c.at('coder').checkUntil).toBeGreaterThan(c.now);
  // A step that failed is no finished work, and neither is a run without a step, such as an answer
  c.w.applyStaff(crew({ tester: working, interpreter: { state: 'working' } }));
  c.w.applyStaff(crew({ tester: { done: false } }));
  expect(c.at('tester').checkUntil).toBeUndefined();
  expect(c.at('interpreter').checkUntil).toBeUndefined();
});

test('a run without a step plays no assignment, and words for work already over are dropped on arrival', () => {
  const c = camp();
  c.run(15);
  c.w.applyStaff(crew({ librarian: { state: 'working' } }));
  expect(c.at('interpreter').path.some((q: { say?: unknown }) => q.say)).toBe(false);
  c.w.applyStaff(crew({ coder: working }));
  c.w.applyStaff(crew());
  let said = false;
  c.run(15, () => (said ||= c.at('interpreter').bubble?.kind === 'work'));
  expect(said).toBe(false);
});

test('small talk is one exchange every two or three minutes, between two people turned to each other, never the same twice running', () => {
  const c = camp();
  const lines: { at: number; text: string; who: string }[] = [];
  const seen = new Set<unknown>();
  c.run(1800, () => {
    for (const [who, p] of c.w.people)
      if (p.bubble?.kind === 'idle' && !seen.has(p.bubble)) {
        seen.add(p.bubble);
        lines.push({ at: c.now, text: p.bubble.text, who });
        const other = lines.at(-2);
        if (lines.length % 2) continue;
        const q = c.at(other!.who);
        expect(c.now - other!.at).toBeGreaterThanOrEqual(1600);
        expect(c.now - other!.at).toBeLessThan(1700);
        expect(Math.sign(p.facing)).toBe(-Math.sign(q.facing));
        expect(Math.sign(iso(q.x, q.y).x - iso(p.x, p.y).x)).toBe(Math.sign(p.facing));
      }
  });
  const talks = lines.filter((_, i) => i % 2 === 0);
  expect(talks.length).toBeGreaterThanOrEqual(9);
  expect(talks.length).toBeLessThanOrEqual(16);
  talks.slice(1).forEach((l, i) => {
    expect(l.text).not.toBe(talks[i].text);
    expect(l.at - talks[i].at).toBeGreaterThanOrEqual(120000);
  });
});

test('every line of small talk has its answer, in both languages', () => {
  for (const dict of [KO, EN]) {
    const answered = Object.keys(dict).filter((k) => k.endsWith('.re'));
    expect(answered.length).toBeGreaterThanOrEqual(12);
    for (const key of answered) expect(dict).toHaveProperty([key.slice(0, -3)]);
  }
  for (const hour of [2, 8, 13, 19]) for (const key of smallTalk(hour)) expect(KO).toHaveProperty([`${key}.re`]);
});

test('the one in front is picked where two overlap', () => {
  const c = camp();
  c.run(1);
  for (const [i, p] of [...c.w.people.values()].entries())
    Object.assign(p, { x: 8 + i * 0.01, y: 22, path: [], sitting: false });
  Object.assign(c.at('interpreter'), { x: 14, y: 20 });
  Object.assign(c.at('writer'), { x: 14.6, y: 20.6 });
  const f = iso(14, 20);
  expect(c.w.at(f.x, f.y - 20)).toBe('writer');
  expect(c.w.at(f.x, f.y - 50)).toBe('interpreter');
  expect(c.w.at(0, 0)).toBeNull();
});

test('nobody walks in over a tent, and nobody walks in on top of another', () => {
  const c = camp();
  const tents = [227, 256].map((deg) => {
    const a = (deg * Math.PI) / 180,
      d = deg === 227 ? 11.8 : 11.4;
    return { x: FIRE.x + d * Math.cos(a), y: FIRE.y + d * Math.sin(a) };
  });
  let over = 0,
    piled = 0,
    n = 0;
  c.run(11, () => {
    const all = [...c.w.people.values()].filter((p) => p.entering && Math.hypot(p.x - FIRE.x, p.y - FIRE.y) < 14);
    for (const p of all) {
      n++;
      if (tents.some((t) => Math.abs(p.x - t.x) < 1.4 && Math.abs(p.y - t.y) < 2)) over++;
      const f = iso(p.x, p.y);
      if (all.some((o) => o !== p && Math.abs(iso(o.x, o.y).x - f.x) < 14 && Math.abs(iso(o.x, o.y).y - f.y) < 40))
        piled++;
    }
  });
  expect(over).toBe(0);
  expect(piled / n).toBeLessThan(0.15);
});

test('no torch burns over a rug, where someone sits', () => {
  for (const t of TORCHES)
    for (const r of RUGS) {
      const f = iso(t.x, t.y, 56),
        g = iso(r.x, r.y);
      expect(Math.abs(f.x - g.x) < 20 && g.y - f.y > -4 && g.y - f.y < 40).toBe(false);
    }
});

test('a report flares the fire once; another session starts with the fire at rest', () => {
  const c = camp();
  c.w.applyLog([], true);
  c.w.applyLog([{ id: 3, who: 'interpreter', scene: 'report', text: '', kind: 'work' }]);
  expect(c.w.mood).toEqual({ kind: 'report', at: c.now });
  c.w.applyLog([{ id: 9, who: 'interpreter', scene: 'failed', text: '', kind: 'rework' }], true);
  expect(c.w.mood).toBeNull();
});

test('a word for someone hemmed in by props is still walked over, never lost', () => {
  const w = createWalkers(() => 0);
  const crew = ['a', 'b'].map((k) => ({ team: k, name: k, color: '#fff', state: 'idle' }));
  w.applyStaff(crew);
  w.applyLog([]);
  for (const p of w.people.values()) Object.assign(p, { x: FIRE.x + 4, y: FIRE.y, path: [], entering: false });
  // Where the teal tent, the wagon, or the edge leaves no room at either side
  const spots = [
    [7.09, 12.1],
    [15.46, 6.52],
    [22.59, 10.17],
    [14.43, 23.61],
  ];
  spots.forEach(([x, y], i) => {
    Object.assign(w.people.get('b')!, { x, y });
    Object.assign(w.people.get('a')!, { path: [], bubble: null });
    w.applyLog([{ id: i + 1, who: 'a', to: 'b', text: `memo ${i}`, kind: 'request', scene: 'note' }]);
    expect(w.people.get('a')!.path.at(-1)?.say?.text).toBe(`memo ${i}`);
  });
});
