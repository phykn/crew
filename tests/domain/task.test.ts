import { expect, test } from 'vitest';
import { judgeStep, nextStatus, satisfied, track } from '../../src/backend/domain/task';
import type { StepRun } from '../../src/backend/domain/records';
import { CREW } from '../support';

test('the status machine refuses moves a task cannot make', () => {
  expect(nextStatus('done', 'REOPEN')).toBe('running');
  expect(nextStatus('stopping', 'STOPPED')).toBe('stopped');
  expect(nextStatus('done', 'WORK')).toBeNull();
  expect(nextStatus('stopped', 'DONE')).toBeNull();
});

test('a review of an older version that arrives late does not satisfy the newer one', () => {
  const w = CREW.workflows.find((x) => x.kind === 'code')!;
  const run = (id: number, stepId: string, verdict: 'pass' | 'rework' | null = null) =>
    ({
      id,
      taskId: 1,
      stepId,
      memberId: 1,
      status: 'done',
      verdict,
      handback: null,
      error: null,
      versionId: null,
      startedAt: '2026-01-01T00:00:00Z',
      endedAt: null,
    }) as const;
  // develop v1 (3), review starts on v1 (4), test sends back (5), develop v2 (6), then review of v1 finishes with pass
  const runs = [
    run(1, 'plan'),
    run(2, 'plan_review', 'pass'),
    run(3, 'develop'),
    run(5, 'test', 'rework'),
    run(6, 'develop'),
    run(4, 'review', 'pass'),
  ];
  expect(satisfied(w, runs, 'review')).toBe(false);
});

test('a task is told step by step: done, at work with who and since when, sent back, and the closing look last', () => {
  const w = CREW.workflows.find((x) => x.kind === 'code')!;
  const judge = judgeStep('감독');
  const at = (minute: number) => `2026-01-01T00:0${minute}:00Z`;
  const run = (id: number, stepId: string, more: Partial<StepRun> = {}): StepRun => ({
    id,
    taskId: 1,
    stepId,
    memberId: id,
    status: 'done',
    verdict: null,
    handback: null,
    error: null,
    versionId: null,
    startedAt: at(id),
    endedAt: null,
    ...more,
  });
  const states = (runs: StepRun[]) => track(w, runs, judge).map((s) => `${s.id} ${s.state}`);
  const planned = [run(1, 'plan'), run(2, 'plan_review', { verdict: 'pass' })];
  expect(states(planned)).toEqual([
    'plan done',
    'plan_review done',
    'develop left',
    'review left',
    'test left',
    'judge left',
  ]);
  const working = [...planned, run(3, 'develop', { status: 'running' })];
  expect(track(w, working, judge)[2]).toEqual({
    id: 'develop',
    label: w.steps[2].label,
    state: 'work',
    memberId: 3,
    since: at(3),
    tries: 1,
  });
  // Sent back, the maker is under way again, and a check that passed what is being redone has to look again
  const redone = [
    ...planned,
    run(3, 'develop'),
    run(4, 'review', { verdict: 'pass' }),
    run(5, 'test', { verdict: 'rework' }),
    run(6, 'develop', { status: 'running' }),
  ];
  expect(states(redone).slice(2)).toEqual(['develop work', 'review back', 'test back', 'judge left']);
  expect(track(w, redone, judge)[2].tries).toBe(2);
});
