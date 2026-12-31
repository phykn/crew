import { changedFiles, type DiffLine, type Handback, type Member, type Task } from '../domain/records';
import { pauses } from '../domain/failure';
import { ancestors, type Step } from '../domain/workflow';
import { isReplan, lastDone, planStep, RESTARTED, satisfied, sendsBack, USER, whyText } from '../domain/task';
import { type Say, baseKey, lineNumbers } from '../../shared';
import type { Tasks } from './tasks';

// What a run whose answer could not be used is told on its retry, in the session that holds its brief
export const retryText = {
  handback: (why: string) =>
    `Your answer could not be used: ${why}. Answer again with the complete structured handback.`,
  missing: (missing: string[]) =>
    `Your handback is missing ${missing.join(' and ')}, which the next step needs. Answer again with the complete handback.`,
};

// What one member needs to do its step: the request, its step, and every earlier step's handback
export async function brief(t: Tasks, task: Task, step: Step) {
  const { store } = t.chat;
  const w = task.workflow;
  const runs = store.listStepRuns(task.id);
  const project = t.projectOf(task);
  const own = lastDone(runs, step.id);
  const before = seenBy(t, task, t.memberFor(task, step));
  // A run cut off by a restart may have saved files already; the new run checks them instead of starting over
  // The run this brief is for is already open, so the one before it is the one that may have been cut
  const cut = runs.filter((r) => r.stepId === step.id && r.status !== 'running').at(-1)?.error === RESTARTED;
  const saved =
    cut && !step.verdict ? changedFiles(store.readBaseline(task.id), await t.chat.files.snapshot(project.path)) : [];
  const earlier = w.steps
    .filter(
      (s) =>
        s.id !== step.id &&
        lastDone(runs, s.id) &&
        // A Claude session that already read a handback is not sent it again
        (!before || lastDone(runs, s.id)!.id > before.id) &&
        (step.after.includes(s.id) || (s.after.length === 0 && ancestors(w, step.id).includes(s.id))),
    )
    .map((s) => {
      const hb = lastDone(runs, s.id)!.handback!;
      // A check judges what was made, not what its maker says of it: only the files reach it
      const made = step.verdict && !s.verdict && baseKey(t.memberFor(task, s).key) !== 'conductor';
      return section(
        `${s.label} (${t.roleOf(task, s)})`,
        made ? { ...hb, summary: '', body: '', points: [], checks: [] } : hb,
      );
    });
  const sentBackBy = sendsBack(w, runs, step.id, own?.id).map((r) =>
    section(
      `Sent back by ${w.steps.find((s) => s.id === r.stepId)?.label ?? (isReplan(r) ? 'the app, to plan again' : 'the user, through the lead')}`,
      r.handback!,
    ),
  );
  return [
    ...(before
      ? [`[Task #${task.id}] ${task.title}, continued`]
      : [`[Task #${task.id}] ${task.title}`, `The user's request, through the lead:\n${task.request}`]),
    `Your step: ${step.label}. ${step.does}`,
    ...(before
      ? []
      : [
          `Project folder: ${project.path}\nYour output folder for files you produce: ${t.chat.runs.outputDir(project, `task-${task.id}`)}`,
        ]),
    ...(earlier.length ? [before ? '# New from earlier steps' : '# Earlier steps', ...earlier] : []),
    // A step handed over from a member who left continues from what they saved
    ...(own && own.memberId !== t.memberFor(task, step).id
      ? ['# This step so far, by the member before you', section(step.label, own.handback!)]
      : []),
    ...(sentBackBy.length ? ['# Fix exactly these points', ...sentBackBy] : []),
    ...(saved.length
      ? [
          `# Cut off by a restart\nYour earlier run of this step was cut off after changing: ${saved.join(', ')}. Read them, keep what is right, and finish the step.`,
        ]
      : []),
    step.verdict
      ? 'Judge it and answer with verdict pass, or rework with each point to fix.'
      : 'Do the step, then answer with your handback.',
    'Answer with the structured handback: summary, body, and where they apply verdict, points, files, checks. Write them in the user’s language.',
  ].join('\n\n');
}

// The member's last finished run of this task, when its Claude session goes on and so still holds what that run was told
function seenBy(t: Tasks, task: Task, member: Member) {
  if (!t.chat.runs.resumes(member, task.sessionId)) return null;
  return (
    t.chat.store
      .listStepRuns(task.id)
      .findLast((r) => r.memberId === member.id && r.stepId !== USER && r.status === 'done') ?? null
  );
}

// The lead words the report itself from each step's outcome; the librarian, who keeps the wiki from it, gets every body
export function report(t: Tasks, task: Task, outcome: Say, full = false) {
  const runs = t.chat.store.listStepRuns(task.id);
  const plan = planStep(task.workflow);
  // A step that changed no file, such as research or a review of the project, found something: its body is the result
  const found = (s: Step, hb: Handback) => !s.verdict && s !== plan && hb.files.length === 0;
  const steps = task.workflow.steps
    .filter((s) => lastDone(runs, s.id))
    .map((s) => {
      const hb = lastDone(runs, s.id)!.handback!;
      return (full || found(s, hb) ? section : outcomeOf)(`${s.id}: ${s.label} (${t.roleOf(task, s)})`, hb);
    });
  const left = task.workflow.steps.filter((s) => !satisfied(task.workflow, runs, s.id)).map((s) => s.label);
  const head =
    outcome.code === 'done'
      ? `[Task #${task.id} finished] "${task.title}" ${task.workflow.steps.some((s) => s.verdict) ? 'passed every check' : 'is finished; no one else checked it'}.`
      : pauses(outcome)
        ? `[Task #${task.id} paused] "${task.title}" had to stop: ${whyText(outcome)}. The work so far is kept, and the user can resume it once that is out of the way.`
        : `[Task #${task.id} stopped] "${task.title}" could not finish: ${whyText(outcome)}.`;
  return [
    head,
    ...steps,
    ...(outcome.code !== 'done' && left.length ? [`## Left to do\n${left.map((l) => `- ${l}`).join('\n')}`] : []),
  ].join('\n\n');
}

// A step's outcome only: what the interpreter reports to the user, who can ask the member for more
function outcomeOf(title: string, hb: Handback) {
  return section(title, { ...hb, body: '' });
}

function section(title: string, hb: Handback) {
  return [
    `## ${title}`,
    hb.summary,
    hb.body,
    hb.verdict ? `Verdict: ${hb.verdict}` : '',
    hb.points.length ? `Points:\n${hb.points.map((p) => `- ${p}`).join('\n')}` : '',
    hb.files.length ? `Files: ${hb.files.join(', ')}` : '',
    hb.checks.length ? `Checks:\n${hb.checks.map((c) => `- ${c}`).join('\n')}` : '',
    hb.notes?.length ? `Notes:\n${hb.notes.map((n) => `- ${n}`).join('\n')}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

// The user's notes on a version's diff, each with the lines it points at as they read in that version
export function notesText(
  notes: { file: string; label: string; lines: DiffLine[]; from: number; to: number; text: string }[],
) {
  const quote = (lines: DiffLine[], from: number, to: number) => {
    // A removed line keeps its number from before the task; any other, its number in the version
    const numbers = lineNumbers(lines);
    return lines.flatMap((line, n) => {
      if (line.kind === 'hunk' || n < from || n > to) return [];
      const number = numbers[n].after ?? numbers[n].before;
      return [`  ${line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '} ${number} | ${line.text}`];
    });
  };
  return [
    'Notes from the user on lines of the changes (+ added, - removed with its number from before the task, otherwise unchanged):',
    ...notes.map((n) => [`${n.file} (${n.label})`, ...quote(n.lines, n.from, n.to), `  Note: ${n.text}`].join('\n')),
  ].join('\n\n');
}
