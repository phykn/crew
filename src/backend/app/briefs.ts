import { changedFiles, type DiffLine, type Handback, type Member, type Task } from '../domain/records';
import { ancestors, type Step } from '../domain/workflow';
import {
  isReplan,
  lastDone,
  pendingJudge,
  planStep,
  REPLAN,
  RESTARTED,
  satisfied,
  sendsBack,
  USER,
  ASSIGN,
  JUDGE,
  whyText,
} from '../domain/task';
import { type Say, baseKey } from '../../shared';
import type { Tasks } from './tasks';

// What a run whose answer could not be used is told on its retry, in the session that holds its brief
export const retryText = {
  assignment: (problem: string) =>
    `Your assignment could not be used: ${problem}. Answer again with a valid assignment.`,
  judgment: (problem: string) =>
    `Your step: judge. Your judgment could not be used: ${problem}. Answer again with a valid judgment.`,
  handback: (why: string) =>
    `Your answer could not be used: ${why}. Answer again with the complete structured handback.`,
  missing: (missing: string[]) =>
    `Your handback is missing ${missing.join(' and ')}, which the next step needs. Answer again with the complete handback.`,
};

// What one member needs to do its step: the request, its step, and every earlier step's handback
export function brief(t: Tasks, task: Task, step: Step) {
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
    cut && !step.verdict ? changedFiles(store.readBaseline(task.id), t.chat.files.snapshot(project.path)) : [];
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
      `Sent back by ${w.steps.find((s) => s.id === r.stepId)?.label ?? (r.stepId === JUDGE ? t.judgeStep().label : isReplan(r) ? 'the app, to plan again' : 'the user')}`,
      r.handback!,
    ),
  );
  return [
    ...(before
      ? [`[Task #${task.id}] ${task.title}, continued`]
      : [`[Task #${task.id}] ${task.title}`, `The user's request, through the interpreter:\n${task.request}`]),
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

// What the conductor needs to judge a task: the request, and every step's report as it stands
export function judgeBrief(t: Tasks, task: Task) {
  const runs = t.chat.store.listStepRuns(task.id);
  const making = task.workflow.steps
    .filter((s) => !s.verdict)
    .map((s) => `- ${s.id}: ${s.label} (${t.roleOf(task, s)})`);
  const word = pendingJudge(runs);
  const before = seenBy(t, task, t.memberFor(task, t.judgeStep()));
  const reports = task.workflow.steps
    .filter((s) => lastDone(runs, s.id) && (!before || lastDone(runs, s.id)!.id > before.id))
    .map((s) => section(`${s.id}: ${s.label} (${t.roleOf(task, s)})`, lastDone(runs, s.id)!.handback!));
  return [
    ...(before
      ? [`[Task #${task.id}] ${task.title}, continued`]
      : [`[Task #${task.id}] ${task.title}`, `The user's request, through the interpreter:\n${task.request}`]),
    word && isReplan(word)
      ? `Your step: judge. The task got stuck: ${word.handback!.summary.slice(REPLAN.length)}. Decide how it goes on: send a step back with new points that get past it, or fail.`
      : word
        ? `Your step: judge. The user added to the request: ${word.handback!.summary}\nDecide which step redoes what, as rework with its points; done only when nothing needs redoing.`
        : 'Your step: judge. Every step has finished and every check passed. Decide from the reports whether the task reached the goal the user asked for.',
    ...(reports.length ? [before ? '# Reports since your last turn' : '# Reports', ...reports] : []),
    `# Steps that can fix points\n${making.join('\n')}`,
    'Answer done when the goal is reached; rework with a target step and its points when something the user asked for is missing or wrong; replan when the plan itself was wrong; fail when only the user can decide. Do not send work back for what the request did not ask.',
    'Answer with the structured judgment. Write summary, body, and points in the user’s language.',
  ].join('\n\n');
}

// What the conductor needs to assign a task: the request, and the kinds and members to choose from
export function assignBrief(t: Tasks, task: Task) {
  const project = t.projectOf(task);
  const kinds = t.chat.workflows.shipped.map((w) => `- ${w.kind}: ${w.use}`);
  const members = t
    .alone(project.id)
    .map((m) => `- ${m.key} (${t.chat.crew.defOf(m).role}): ${t.chat.crew.defOf(m).description}`);
  return [
    `[Task #${task.id}] ${task.title}`,
    `The user's request, through the interpreter:\n${task.request}`,
    `Your step: assign. Decide how this task is done.`,
    `Project folder: ${project.path}`,
    `# Kinds\n${kinds.join('\n')}`,
    `# Members who can take a request alone\n${members.join('\n')}`,
    'A kind runs its steps with the members its workflow names. Give one member the whole request only when the request is that member’s work alone and needs none of the checks. A code change is small when it stays within one or two files and needs no design choice, which skips the plan and its review.',
    'Answer with the structured assignment: summary, body, kind, size, and member only when one member takes it alone. Write summary and body in the user’s language.',
  ].join('\n\n');
}

// The member's last finished run of this task, when its Claude session goes on and so still holds what that run was told
function seenBy(t: Tasks, task: Task, member: Member) {
  if (!t.chat.runs.resumes(member, task.sessionId)) return null;
  return (
    t.chat.store
      .listStepRuns(task.id)
      .findLast((r) => r.memberId === member.id && ![USER, ASSIGN].includes(r.stepId) && r.status === 'done') ?? null
  );
}

// The interpreter words the report itself from each step's outcome; the librarian, who keeps the wiki from it, gets every body
export function report(t: Tasks, task: Task, outcome: Say, full = false) {
  const runs = t.chat.store.listStepRuns(task.id);
  const plan = planStep(task.workflow);
  // A step that changed no file, such as research or a review of the project, found something: its body is the result
  const found = (s: Step, hb: Handback) => !s.verdict && s !== plan && hb.files.length === 0;
  const steps = task.workflow.steps
    .filter((s) => lastDone(runs, s.id))
    .map((s) => {
      const hb = lastDone(runs, s.id)!.handback!;
      return (full || found(s, hb) ? section : outcomeOf)(`${s.label} (${t.roleOf(task, s)})`, hb);
    });
  const judged = lastDone(runs, JUDGE);
  if (judged)
    steps.push(
      (full ? section : outcomeOf)(
        `${t.judgeStep().label} (${t.chat.crew.defOf(t.memberFor(task, t.judgeStep())).role})`,
        judged.handback!,
      ),
    );
  const left = task.workflow.steps.filter((s) => !satisfied(task.workflow, runs, s.id)).map((s) => s.label);
  const head =
    outcome.code === 'done'
      ? `[Task #${task.id} finished] "${task.title}" passed every check.`
      : outcome.code === 'limit'
        ? `[Task #${task.id} paused] "${task.title}" stopped at the model usage limit; it can resume once the limit resets.`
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
    let before = 0;
    let after = 0;
    return lines.flatMap((line, n) => {
      if (line.kind === 'hunk') {
        const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line.text);
        before = Number(hunk?.[1] ?? 1);
        after = Number(hunk?.[2] ?? 1);
        return [];
      }
      const number = line.kind === 'del' ? before++ : after++;
      if (line.kind === 'same') before++;
      if (n < from || n > to) return [];
      return [`  ${line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '} ${number} | ${line.text}`];
    });
  };
  return [
    'Notes from the user on lines of the changes (+ added, - removed with its number from before the task, otherwise unchanged):',
    ...notes.map((n) => [`${n.file} (${n.label})`, ...quote(n.lines, n.from, n.to), `  Note: ${n.text}`].join('\n')),
  ].join('\n\n');
}
