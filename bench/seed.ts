import { Store } from '../src/backend/adapters/sqlite/store';
import type { Handback } from '../src/backend/domain/records';
import type { Workflow } from '../src/backend/domain/workflow';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const crew = path.join(__dirname, '..', 'crew');
const PARAGRAPH =
  '로그인 화면의 입력 칸을 정리하고 `src/login.tsx`의 검사를 한곳으로 모았습니다. **저장 전에** 값을 확인하며, 실패하면 이유를 칸 아래에 보여 줍니다.';
const REPORT = `## 바뀐 것\n\n${PARAGRAPH}\n\n- 이메일 형식 검사\n- 비밀번호 길이 검사\n- [문서](https://example.com) 갱신\n\n\`\`\`ts\nexport const valid = (s: string) => s.includes('@');\n\`\`\`\n\n${PARAGRAPH}`;

// A record as heavy use leaves one, written through the app's own store: one long session and `others` shorter ones
export function seed(file: string, project: string, { tasks = 60, others = 30 } = {}) {
  const store = new Store(file);
  store.db.exec('PRAGMA synchronous = OFF');
  const agents = Object.keys(JSON.parse(fs.readFileSync(path.join(crew, 'agents.json'), 'utf8')));
  const code = JSON.parse(fs.readFileSync(path.join(crew, 'workflows', 'code.json'), 'utf8'));
  const workflow = {
    ...code,
    name: '코드 변경',
    steps: code.steps.map((s: { id: string }) => ({ after: [], requires: [], ...s, label: s.id })),
  } as Workflow;
  store.transact(() => {
    const { id: projectId } = store.addProject(project);
    store.seedMembers(
      projectId,
      agents.map((key) => ({ key, nickname: key, model: 'claude-sonnet-5-6' })),
    );
    const members = store.listMembers(projectId);
    for (let s = 0; s <= others; s++) {
      const session = store.createSession(projectId);
      store.nameSession(session.id, s === others ? '긴 대화' : `대화 ${s + 1}`);
      const runs = members.map((m) => store.openAgentSession(session.id, m.id).id);
      const count = s === others ? tasks : Math.ceil(tasks / 4);
      for (let n = 0; n < count; n++) {
        const title = `로그인 화면 고치기 ${n + 1}`;
        store.addMessage(session.id, 'user', `${title} 부탁해`);
        store.addMessage(session.id, 'secretary', '시작했습니다. 끝나면 알려 드리겠습니다.');
        const task = store.createTask({ sessionId: session.id, kind: 'code', title, request: PARAGRAPH, workflow });
        store.writeTaskStatus(task.id, 'running', '', { code: 'task.start', title });
        workflow.steps.forEach((step, i) => {
          const member = members[(n + i) % members.length];
          const hb: Handback = {
            summary: `${step.id} 단계를 마쳤습니다`,
            body: REPORT,
            verdict: step.verdict ? 'pass' : undefined,
            points: [],
            files: ['src/login.tsx', 'src/valid.ts'],
            checks: ['npm test: 24개 통과'],
            notes: [],
          };
          const version = store.addVersion(task.id, hb.files, { 'src/login.tsx': `${n}-${i}`, 'src/valid.ts': `${n}` });
          store.finishStepRun(store.startStepRun(task.id, step.id, member.id, version), 'done', hb);
          store.finishRun(store.startRun(runs[(n + i) % runs.length], 'claude-sonnet-5-6', task.id), {
            status: 'done',
            usage: { turns: 9, inputTokens: 52_000, outputTokens: 2_400, costUsd: 0.21 },
          });
          for (const verdict of ['rework', 'pass'] as const)
            store.addEvent({
              sessionId: session.id,
              taskId: task.id,
              memberId: member.id,
              kind: 'step',
              say: { code: 'step.done', role: member.key, step: step.id, verdict, summary: hb.summary },
              detail: JSON.stringify({ ...hb, verdict }),
            });
        });
        store.writeTaskStatus(task.id, 'done', '', { code: 'task.done', title });
        store.addMessage(session.id, 'secretary', `${n + 1}번째 보고\n\n${REPORT}`, null, [], task.id);
      }
      store.addMessage(session.id, 'secretary', `${s === others ? '긴 대화' : `대화 ${s + 1}`} 마지막 말`);
      // The long session is the one the window opens on
      store.writeSetting('last', JSON.stringify({ projectId, sessionId: session.id }));
    }
  });
  store.db.close();
}

// Makes the project a git repository that kept every version in the record, as the app does; one commit stands for all
export function keepVersions(file: string, project: string) {
  const git = (args: string[], input = '') =>
    execFileSync('git', ['-c', 'user.name=u', '-c', 'user.email=u@x', ...args], { cwd: project, input }).toString();
  git(['init', '-q']);
  git(['add', '-A']);
  git(['commit', '-q', '-m', 'start']);
  const store = new Store(file);
  const rows = store.db.prepare('SELECT id, task_id AS task FROM versions').all() as { id: number; task: number }[];
  store.db.close();
  const names = [...new Set(rows.map((r) => `${r.task}/base`)), ...rows.map((r) => `${r.task}/version-${r.id}`)];
  const head = git(['rev-parse', 'HEAD']).trim();
  git(['update-ref', '--stdin'], names.map((n) => `create refs/crew/task-${n} ${head}\n`).join(''));
}

// A source tree of this many files, most small and some big, the same on every run
export function fillProject(project: string, files: number) {
  let x = 12_345;
  const random = () => (x = (x * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648;
  const text = Array.from({ length: 41_000 }, () => Math.floor(random() * 16).toString(16)).join('');
  for (let i = 0; i < files; i++) {
    const dir = path.join(project, 'src', `m${i % 200}`, `s${i % 7}`);
    if (i < 1400) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `part-${i}.ts`), `// ${i}\n${text.slice(0, 200 + random() ** 3 * 40_000)}`);
  }
}
