import path from 'node:path';
import type { StepRun } from './records';
import { lastDone, makers } from './task';
import { ancestors, type Step, type Workflow } from './workflow';

// A change to more code files than this is read by a reviewer as well as tested
export const SMALL = 2;
const DOCS = new Set(
  'md mdx txt rst adoc pdf doc docx ppt pptx xls xlsx csv tsv png jpg jpeg gif webp svg'.split(' ').map((e) => `.${e}`),
);

// The checks a workflow puts on what it makes, leaving out those on a plan
export const checksOf = (w: Workflow) => {
  const made = new Set(makers(w).map((s) => s.id));
  return w.steps.filter((s) => s.verdict && s.rework && made.has(s.rework));
};

// The checks a change still lacks, told from the files it really changed and never from what anyone said of its size.
// writes says who writes the project, who names the member at a step, and rules are the project's own for code and documents
export function owedChecks(
  w: Workflow,
  runs: StepRun[],
  o: { writes: (s: Step) => boolean; who: (s: Step) => string; code: Step[]; doc: Step[] },
): Step[] {
  const wrote = w.steps.filter((s) => !s.verdict && o.writes(s) && lastDone(runs, s.id)?.handback?.files.length);
  if (!wrote.length) return [];
  const files = [...new Set(wrote.flatMap((s) => lastDone(runs, s.id)!.handback!.files))];
  const code = files.filter((f) => !DOCS.has(path.extname(f).toLowerCase()));
  // A check counts only when it comes after every change and is not made by whoever made one
  const makersKeys = new Set(wrote.map(o.who));
  const checks = w.steps.filter(
    (s) => s.verdict && !makersKeys.has(o.who(s)) && wrote.every((m) => ancestors(w, s.id).includes(m.id)),
  );
  const small = code.length <= SMALL;
  const rules = code.length ? o.code : o.doc;
  const owed = small
    ? checks.length
      ? []
      : [rules.find((s) => s.role === 'tester') ?? rules[0]].filter(Boolean)
    : rules.filter((r) => !checks.some((c) => c.role === r.role));
  // The changes nothing else follows, so a check waits for all of them
  const last = wrote.filter((s) => !wrote.some((x) => ancestors(w, x.id).includes(s.id)));
  const taken = new Set(w.steps.map((s) => s.id));
  return owed.map((s) => {
    let id = s.id;
    while (taken.has(id)) id += '_again';
    taken.add(id);
    return { ...s, id, after: last.map((m) => m.id), rework: last.at(-1)!.id };
  });
}
