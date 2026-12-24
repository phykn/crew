import type { Member } from '../domain/records';
import type { ConversationRecords, ToolGate } from './ports';
import { checkCall, type Policy } from '../domain/policy';
import { ALLOW, REFUSE } from '../domain/answers';
import type { Questions } from './questions';
import type { Say } from '../../shared';

// Enough for any command a person would read to its end; what is longer says how much is left out
const SHOWN = 20_000;

// What a call reaches, as its card shows it: the command, file, or address, or for any other tool, such as a server's, all it was given
function reach(tool: string, input: Record<string, unknown>) {
  const { command, file_path, notebook_path, url, query } = input;
  const main = tool.startsWith('mcp__') ? undefined : (command ?? file_path ?? notebook_path ?? url ?? query);
  const text = main !== undefined ? String(main) : Object.keys(input).length ? JSON.stringify(input, null, 2) : '';
  return { what: text.slice(0, SHOWN), left: Math.max(0, text.length - SHOWN) };
}

function refused(reason: string) {
  return `Blocked by the crew guard: ${reason}. Do not work around it; say what you needed and why when you hand back your work.`;
}

type GuardDeps = {
  store: ConversationRecords;
  questions: Questions;
  policy: () => Policy;
  sessionId: number;
  taskId: number | null;
  member: Member;
  nickname: string;
  // Tells the window of a new line in the log
  logged: () => void;
  // Holds the write reservation for an allowed call; a reason comes back when the call must not go ahead yet
  reserve: (tool: string, input: Record<string, unknown>) => Promise<string | null>;
};

// One member's guard inside one task: denials go to the log, approvals are asked in the interpreter's chat and kept for the task
export function guardMember({
  store,
  questions,
  policy,
  sessionId,
  taskId,
  member,
  nickname,
  logged,
  reserve,
}: GuardDeps): ToolGate {
  const record = (kind: 'denied' | 'approved' | 'refused', say: Say) => {
    store.addEvent({ sessionId, taskId, memberId: member.id, kind, say, detail: null });
    logged();
  };
  const allow = async (tool: string, input: Record<string, unknown>) => {
    const late = await reserve(tool, input);
    return late
      ? ({ behavior: 'deny', message: late } as const)
      : ({ behavior: 'allow', updatedInput: input } as const);
  };
  const ask = async (tool: string, input: Record<string, unknown>, reason: Say) => {
    const answer = await questions.ask({
      sessionId,
      taskId,
      kind: 'approval',
      // The card itself says it asks, so it names only who and why
      say: { code: 'card.approval', role: member.key, nickname, reason, ...reach(tool, input) },
      // The last option is the card's main button, so allowing is the one that stands out
      options: [REFUSE, ALLOW],
      payload: { memberId: member.id, tool },
    });
    return answer === ALLOW;
  };
  return async (tool, input) => {
    const now = policy();
    if (now.mode === 'bypass') return allow(tool, input);
    const verdict = checkCall(now, tool, input);
    if (verdict.kind === 'allow') return allow(tool, input);
    if (verdict.kind === 'deny') {
      record('denied', { code: 'guard.denied', tool, reason: verdict.reason });
      return { behavior: 'deny', message: refused(verdict.reason) };
    }
    if (now.mode === 'auto') {
      record('approved', { code: 'guard.auto', tool, reason: verdict.say });
      return allow(tool, input);
    }
    // An approval already given for this tool in this task holds
    if (store.isGranted(sessionId, taskId, member.id, tool)) return allow(tool, input);
    const ok = await ask(tool, input, verdict.say);
    record(ok ? 'approved' : 'refused', {
      code: ok ? 'guard.approved' : 'guard.refused',
      tool,
      reason: verdict.say,
    });
    // The permissions may have changed while the user was deciding; the approval answered the question as it was asked
    const after = checkCall(policy(), tool, input);
    if (ok && after.kind !== 'allow' && !(after.kind === 'ask' && after.reason === verdict.reason)) {
      return { behavior: 'deny', message: refused('permissions changed while waiting for approval') };
    }
    return ok ? allow(tool, input) : { behavior: 'deny', message: refused('the user did not allow it') };
  };
}
