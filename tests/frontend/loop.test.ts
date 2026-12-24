import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createLoop } from '../../src/frontend/camp/stage/loop';

// A display as Chromium shows it: a beat asked for comes at once when this beat's was not yet given, with the time the
// beat began, and otherwise with the next one
let asked: ((now: number) => void) | null = null,
  asks = 0,
  given = -1;
function run(ms: number, hz = 60) {
  for (let i = 0; i < ms; i++) {
    vi.advanceTimersByTime(1);
    const beat = Math.floor((performance.now() * hz) / 1000);
    if (!asked || beat === given) continue;
    given = beat;
    const f = asked;
    asked = null;
    f((beat * 1000) / hz);
  }
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'], now: 0 });
  [asked, asks, given] = [null, 0, -1];
  vi.stubGlobal('requestAnimationFrame', (f: (now: number) => void) => {
    asked = f;
    return ++asks;
  });
  vi.stubGlobal('cancelAnimationFrame', () => (asked = null));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// The times drawn at a rate, from the first
function drawing(rate: number) {
  const at: number[] = [];
  return { at, loop: createLoop((now) => (at.push(now), rate)) };
}

test('the camp is drawn as often as it asks, evenly, on a 60 Hz and a 120 Hz display alike', () => {
  for (const hz of [60, 120])
    for (const rate of [60, 30, 15]) {
      const { at, loop } = drawing(rate);
      run(1000, hz);
      loop.stop();
      const gaps = at.slice(1).map((t, i) => t - at[i]);
      expect(Math.abs(at.length - rate)).toBeLessThanOrEqual(1);
      expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThan(0.01);
    }
});

test('between two slow frames the display is not asked for a beat, which would keep the whole window drawing', () => {
  for (const hz of [60, 120]) {
    asks = 0;
    const { at, loop } = drawing(15);
    run(1000, hz);
    loop.stop();
    expect(asks).toBeLessThanOrEqual(at.length + 1);
  }
});

test('news is drawn at the next beat, and a stopped loop asks for no more', () => {
  const { at, loop } = drawing(15);
  run(25);
  expect(at).toHaveLength(1);
  loop.wake();
  run(17);
  expect(at).toHaveLength(2);
  expect(at[1] - at[0]).toBeLessThan(34);
  loop.stop();
  run(500);
  expect(at).toHaveLength(2);
  expect(asked).toBeNull();
});
