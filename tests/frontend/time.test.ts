import { expect, test, vi } from 'vitest';
import { clock, day, duration, sameDay, stamp, when } from '../../src/frontend/time';

test("a UTC record time reads in the user's own time zone, across the date line", () => {
  const zone = process.env.TZ;
  process.env.TZ = 'Asia/Seoul';
  try {
    expect(clock('2026-11-19T23:15:00.000Z')).toBe('08:15');
    expect(stamp('2026-11-19T23:15:00.000Z')).toBe('11-20 08:15');
    expect(clock('2026-11-19T23:15:07.000Z', true)).toBe('08:15:07');
  } finally {
    process.env.TZ = zone;
  }
});

test('a run time reads in seconds, then minutes, then hours', () => {
  expect(duration(42.4)).toBe('42초');
  expect(duration(754)).toBe('12분 34초');
  expect(duration(3 * 3600 + 5 * 60 + 9)).toBe('3시간 5분');
});

test('days turn at midnight in the user’s time zone, and a day names its year only when it is another', () => {
  const zone = process.env.TZ;
  process.env.TZ = 'Asia/Seoul';
  vi.useFakeTimers({ now: new Date('2026-12-24T03:00:00.000Z') });
  try {
    expect(sameDay('2026-11-19T14:59:00.000Z', '2026-11-19T15:00:00.000Z')).toBe(false);
    expect(sameDay('2026-11-19T15:00:00.000Z', '2026-11-20T14:59:00.000Z')).toBe(true);
    expect(day('2026-11-19T15:00:00.000Z')).toBe('11월 20일 금요일');
    expect(day('2025-12-31T14:59:00.000Z')).toBe('2025년 12월 31일 수요일');
  } finally {
    vi.useRealTimers();
    process.env.TZ = zone;
  }
});

test('a list tells today by the time, and any other day by its date, with the year once it is not this one', () => {
  vi.useFakeTimers({ now: new Date(2026, 10, 20, 15, 0) });
  try {
    expect(when(new Date(2026, 10, 20, 9, 5).toISOString())).toBe('09:05');
    expect(when(new Date(2026, 10, 19, 9, 5).toISOString())).toBe('11월 19일');
    expect(when(new Date(2025, 10, 19, 9, 5).toISOString())).toBe('2025년 11월 19일');
  } finally {
    vi.useRealTimers();
  }
});
