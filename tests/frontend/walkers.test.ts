import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { FIRE, GROUND, RUGS, blocked } from '../../src/frontend/camp/layout.js';
import { createWalkers, smallTalk } from '../../src/frontend/camp/walkers.js';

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
