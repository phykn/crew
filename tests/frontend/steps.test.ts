import { expect, test } from 'vitest';
import type { Step } from '../../src/backend/domain/workflow';
import { canFollow, freeBelow, reworkOf, shift } from '../../src/frontend/steps';

const step = (id: string, after: string[], verdict = false) => ({ id, after, verdict }) as Step;
const STEPS = [step('plan', []), step('check', ['plan'], true), step('make', ['check']), step('test', ['make'], true)];

test('a step may only wait for one that does not already wait for it, and a check sends back to the nearest maker', () => {
  expect(canFollow('plan', 'test', STEPS)).toBe(true);
  expect(canFollow('test', 'plan', STEPS)).toBe(false);
  expect(canFollow('make', 'make', STEPS)).toBe(false);
  expect(reworkOf('test', STEPS)).toBe('make');
  expect(reworkOf('check', STEPS)).toBe('plan');
  expect(reworkOf('plan', STEPS)).toBeUndefined();
});

test('a new step stands right beside what is already under the one it follows', () => {
  const box = (x: number, y: number) => ({ x, y, width: 100, height: 50 });
  const gap = { x: 10, y: 30 };
  expect(freeBelow(box(0, 0), [box(0, 0)], gap)).toEqual({ x: 0, y: 80 });
  expect(freeBelow(box(0, 0), [box(-55, 80), box(55, 80)], gap)).toEqual({ x: 165, y: 80 });
});

test('a flow that fits is centred, and a longer one shows its center with no empty room at its ends', () => {
  expect(shift(500, 10, 1, 0, 100, 50)).toBe(200);
  expect(shift(500, 10, 1, 0, 1000, 500)).toBe(-250);
  expect(shift(500, 10, 1, 0, 1000, 20)).toBe(10);
  expect(shift(500, 10, 1, 0, 1000, 990)).toBe(-510);
});
