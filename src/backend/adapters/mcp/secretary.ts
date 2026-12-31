import { z } from 'zod';
import type { Sdk } from '../claude/agent';
import { text } from './text';
import { problemText } from '../../domain/workflow';
import type { Chat } from '../../app/chat';
import type { Task } from '../../domain/records';
import { wikiTools } from './wiki';
import { CANCEL } from '../../domain/answers';
import { failure, failureText } from '../../domain/failure';

// The steps the lead chooses for one request
const Steps = z
  .array(
    z.object({
      id: z
        .string()
        .regex(/^[a-z_]+$/)
        .describe('A short name in lowercase letters and _, such as develop'),
      member: z.string().describe('The key of the member who does it, such as coder'),
      label: z.string().min(1).max(20).describe("A word or two in the user's language, shown on the task's card"),
      does: z.string().min(1).describe('What to do in this step and how to tell it is done'),
      after: z.array(z.string()).optional().describe('The ids it waits for; steps that wait for nothing run at once'),
      checks: z.string().optional().describe('For a check only: the id of the step it judges and may send back'),
    }),
  )
  .max(12);

// The app's own tools for the interpreter in one session; a call is how it opens real work for the crew
export function secretaryTools(sdk: Sdk, chat: Chat, sessionId: number) {
  const projectId = () => chat.store.projectOf(sessionId).id;
  const secretary = chat.store.readMember(projectId(), 'interpreter');
  const kinds = chat.workflows.shipped.map((w) => w.kind) as [string, ...string[]];
  // Only a task of this conversation can be reached, whatever id is given
  const ownTask = (id: number) => chat.store.listTasks(sessionId).find((t) => t.id === id) ?? null;
  const memberOf = (name: string) => {
    const m = chat.members.find(projectId(), name);
    return m?.status === 'hired' ? m : null;
  };
  return sdk.createSdkMcpServer({
    name: 'crew',
    tools: [
      ...wikiTools(sdk, chat, secretary, sessionId, null),
      sdk.tool(
        'start_task',
        'Open a task for the crew when the request needs real work: changing files, research, writing, or an improvement review. ' +
          'You decide how it is done: give steps chosen for this request, as few as it needs, or the kind of a saved workflow to run it whole. ' +
          'The app adds a test or a review by itself to any change that has none, so leave those out unless you want something particular checked. ' +
          'You are told the result later and report it to the user then.',
        {
          title: z
            .string()
            .min(1)
            .max(40)
            .describe("A few words in the user's language naming the task, shown on its card"),
          request: z.string().min(1).describe("The user's request in full, with any scope you settled with them"),
          original: z
            .string()
            .min(1)
            .describe(
              "The user's own words for this request, exactly as they wrote them, so the crew can check your reading",
            ),
          steps: Steps.optional().describe('The steps for this request alone; leave out when you give a kind'),
          kind: z
            .enum(kinds)
            .optional()
            .describe(
              `Instead of steps, a saved workflow: ${chat.workflows.shipped.map((w) => `${w.kind}: ${w.use}`).join(' ')}`,
            ),
        },
        async (a) => {
          if (!a.kind === !a.steps?.length) return text('Not started: give either steps or a kind, not both.');
          const request = `${a.request}

The user's own words:
${a.original}`;
          const task = a.kind
            ? chat.tasks.start(sessionId, a.kind, a.title, request)
            : chat.tasks.lead(sessionId, a.title, request, a.steps!);
          if (typeof task === 'string') return text(`Not started: ${task}.`);
          return text(`Started task #${task.id} "${task.title}".`);
        },
      ),
      sdk.tool(
        'ask_user',
        'Ask the user to pick when their request can be read more than one way and the crew would otherwise guess. A card under your message shows the choices; your answer waits for their pick, or for what they write in the chat instead, which comes back as the result.',
        {
          question: z.string().min(1).describe("The question in one sentence, in the user's language"),
          options: z
            .array(z.string().min(1))
            .min(2)
            .max(4)
            .describe("Each reading, a few words in the user's language"),
        },
        async (a) => {
          const answer = await chat.questions.choose(sessionId, { code: 'card.ask', question: a.question }, a.options);
          if (answer === CANCEL)
            return text('The user did not pick. If their own words follow, go by those; otherwise ask in words.');
          const how = a.options.includes(answer) ? 'The user chose' : 'The user answered in their own words';
          return text(`${how}: ${answer}`);
        },
      ),
      sdk.tool(
        'ask_member',
        'Ask a member about its work, such as what it is doing now, what it found, or why it chose something, without disturbing it: a copy of its session answers and its work goes on untouched. Words meant to change the work go to reopen_task instead.',
        {
          role: z.string().describe("The member's key or its role as the window names it"),
          question: z.string().min(1).describe("The user's question in their words"),
        },
        async (a) => {
          const member = memberOf(a.role);
          if (!member) return text(`${a.role} is not hired now.`);
          const role = chat.crew.defOf(member).role;
          const out = await chat.runs.ask(member, sessionId, a.question);
          if (!out) return text(`${role} has not worked in this session yet, so there is no conversation to ask.`);
          return text(out.status === 'done' ? out.text : `${role} could not answer: ${failureText(failure(out))}`);
        },
      ),
      sdk.tool(
        'read_workflow',
        "Read a task kind's current rules for this project, with the version to base a change on. shipped is there when they were changed from the rules the app came with; save those to go back.",
        { kind: z.enum(kinds) },
        async (a) => {
          const { version, rules, shipped } = chat.workflows.read(projectId(), a.kind);
          return text(JSON.stringify({ version, rules, ...(shipped && { shipped }) }));
        },
      ),
      sdk.tool(
        'change_workflow',
        'Save changed rules for a task kind, based on the version you read. scope: future (from now on: new tasks), current (this task too: also the remaining steps of task_id), once (only this time: task_id only, not saved for later).',
        {
          kind: z.enum(kinds),
          base_version: z.number().int(),
          rules: z.record(z.string(), z.unknown()),
          scope: z.enum(['future', 'current', 'once']),
          task_id: z.number().int().optional(),
          reason: z.string().optional().describe("Why, in the user's language; kept with the new version"),
        },
        async (a) => {
          if (a.task_id && !ownTask(a.task_id)) return text(`Not saved: this conversation has no task #${a.task_id}.`);
          const r = chat.workflows.save({
            projectId: projectId(),
            kind: a.kind,
            base: a.base_version,
            rules: a.rules,
            by: { name: 'interpreter' },
            scope: a.scope,
            taskId: a.task_id,
            reason: a.reason,
          });
          return text(r.ok ? `Saved as version ${r.version}.` : `Not saved: ${r.problems.map(problemText).join('; ')}`);
        },
      ),
      sdk.tool(
        'reassign',
        "Give a task's steps from a member who left to another before reopening or resuming it. The new member gets the saved handback.",
        {
          task_id: z.number().int(),
          from_role: z.string().describe('Key or role as the window names it'),
          to_role: z.string().describe('Key or role as the window names it'),
        },
        async (a) => {
          const to = memberOf(a.to_role);
          if (!to) return text(`${a.to_role} is not hired now.`);
          // The member who left is no longer hired, so it is looked up among everyone
          const from = chat.members.find(projectId(), a.from_role);
          if (!from) return text(`${a.from_role} is not in the crew.`);
          const task = ownTask(a.task_id);
          if (!task) return text(`This session has no task #${a.task_id}.`);
          const moved = chat.tasks.reassign(task, chat.crew.defOf(from).role, to);
          return text(
            moved.length ? `Handed ${moved.join(', ')} to ${a.to_role}.` : `${a.from_role} holds no step of this task.`,
          );
        },
      ),
      sdk.tool(
        'reopen_task',
        'When the user asks to change the result of a finished task, or adds to a task still at work ("and also ..."), reopen that same task with what they want changed instead of starting a new one; a task at work takes it in without stopping, and a stopped or failed one goes on from where it was. ' +
          'The words go to the step you name, or without one to its plan or to whoever made the result; give steps to add new ones instead, such as research it turned out to need. ' +
          'Leave task_id out when the user did not say which task ("redo that"): the app then asks the user with a card. A separate request is a new task.',
        {
          task_id: z.number().int().optional(),
          change: z.string().min(1).describe('What the user wants changed, in their words'),
          step: z.string().optional().describe('The id of the one step to redo, as the report names it'),
          steps: Steps.optional().describe('New steps to add; they may come after any step the task has'),
        },
        async (a) => {
          const task = await pickTask(chat, sessionId, a.task_id, a.change);
          if (task === CANCEL)
            return text('The user did not pick a task on the card; if their own words follow, go by those.');
          if (!task) return text(a.task_id ? `This session has no task #${a.task_id}.` : 'There is no task to reopen.');
          const problem = chat.tasks.leadReopens(task, a.change, a);
          return text(problem ? `Not reopened: ${problem}.` : `Task #${task.id} is going again.`);
        },
      ),
    ],
  });
}
// Which task an unnamed follow-up means: the only finished one, or the one the user picks from a card
async function pickTask(chat: Chat, sessionId: number, id: number | undefined, change: string) {
  const tasks = chat.store.listTasks(sessionId);
  if (id) return tasks.find((t) => t.id === id) ?? null;
  const done = tasks.filter((t) => t.status === 'done');
  if (done.length <= 1) return done[0] ?? null;
  const label = (t: Task) => `#${t.id} ${t.title}`;
  // Held until the user answers: reopening the wrong task would redo finished work
  const choice = await chat.questions.choose(sessionId, { code: 'card.redo', change }, done.map(label));
  return choice === CANCEL ? CANCEL : (done.find((t) => label(t) === choice) ?? null);
}
