import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { answerFolderDialog, launchApp, makeScratch, openProject, openTask, taskRow } from './launch';
import { NAMES } from '../src/frontend/locale';

// One task whose 조사 has no scripted answer, so it stays on the list (failed) while the editor is open and closed
const SCRIPT = {
  리드: [
    {
      call: {
        name: 'start_task',
        input: { original: '원문', title: '자료 조사', request: 'x', kind: 'research' },
      },
      text: '시작했습니다.',
    },
    { text: '실패 보고' },
  ],
};

test('the editor saves review and test in parallel after 코드 작성 as a new version, keeps the layout, and leaves the session as it was', async () => {
  const scratch = makeScratch();
  const app = await launchApp(scratch.db, SCRIPT);
  const page = await openProject(app, scratch.project);
  await page.getByLabel('메시지').fill('자료 조사해줘');
  await page.getByLabel('메시지').press('Enter');
  await expect(taskRow(page, '자료 조사')).toBeVisible();

  const open = async () => {
    await page.getByRole('tab', { name: '워크플로우' }).click();
  };
  await open();
  const editor = page.getByLabel('워크플로우 편집');
  await expect(editor.getByLabel('단계 코드 작성')).toContainText('코드 작성');
  const handle = (id: string, end: 'source' | 'target') =>
    editor.locator(`.react-flow__node[data-id="${id}"] .react-flow__handle.${end}`);
  const relink = async (from: string, to: string, cut: string) => {
    // Links from 코드 작성 fan out and overlap at their middles, so the click goes to the named link itself
    await editor.getByLabel(cut).dispatchEvent('click');
    await editor.getByLabel('연결 끊기').click();
    await handle(from, 'source').dragTo(handle(to, 'target'));
  };

  // 시험 after 코드 검토 (one after the other), saved as version 1; its rework still goes to 코드 작성
  await relink('review', 'test', '코드 작성 → 시험');
  await expect(editor.getByLabel('코드 검토 → 시험')).toHaveCount(1);
  await expect(editor.getByLabel('단계 시험')).toContainText('안 되면 코드 작성으로');
  await editor.getByRole('button', { name: '저장', exact: true }).click();
  await expect(editor).toContainText('버전 1 저장');
  // Back to both after 코드 작성, side by side, and the node moved down: version 2
  await relink('develop', 'test', '코드 검토 → 시험');
  const box = (await editor.getByLabel('단계 시험').boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 90, { steps: 8 });
  await page.mouse.up();
  await editor.getByRole('button', { name: '저장', exact: true }).click();
  await expect(editor).toContainText('버전 2 저장');
  // Flow coordinates, which do not depend on how the view is zoomed
  const where = () =>
    editor.locator('.react-flow__node[data-id="test"]').evaluate((n) => (n as HTMLElement).style.transform);
  const moved = await where();
  await page.getByRole('tab', { name: '대화' }).click();
  await expect(taskRow(page, '자료 조사')).toBeVisible();

  await open();
  await expect(editor.getByRole('button', { name: '저장', exact: true })).toHaveAttribute('title', '버전 2');
  await expect(editor.locator('.react-flow__edge')).toHaveCount(4);
  await expect(editor.getByLabel('코드 작성 → 시험')).toHaveCount(1);
  await expect(editor.getByLabel('코드 검토 → 시험')).toHaveCount(0);
  expect(await where()).toBe(moved);
  await expect(page.getByLabel('대화 고르기')).toHaveText('자료 조사해줘');
  await app.close();
});

test('a new step follows the picked one, cannot be saved without instructions, and every save can be taken back', async () => {
  const scratch = makeScratch();
  const app = await launchApp(scratch.db);
  const page = await openProject(app, scratch.project);
  await page.getByRole('tab', { name: '워크플로우' }).click();
  const editor = page.getByLabel('워크플로우 편집');
  const status = editor.getByRole('status');
  await expect(status).toHaveText('샘플입니다. 평소에는 리드가 업무마다 직접 짭니다');
  await editor.getByLabel('단계 코드 작성').click();
  await editor.getByRole('button', { name: '단계 추가' }).click();
  // Its name is ready to be typed over
  await page.keyboard.type('문서 고치기');
  await expect(editor.getByLabel('코드 작성 → 문서 고치기')).toHaveCount(1);
  await editor.getByRole('button', { name: '저장', exact: true }).click();
  await expect(status).toHaveText('문서 고치기 단계의 할 일을 적어 주세요');
  await expect(editor.getByRole('textbox', { name: '할 일' })).toBeFocused();
  await page.keyboard.type('README를 고친다');
  // Steps are linked without the pointer too, and one that waits for this step is not offered
  const after = editor.getByRole('group', { name: '먼저 끝나야 할 단계' });
  await after.getByText('시험', { exact: true }).click();
  await expect(editor.getByLabel('시험 → 문서 고치기')).toHaveCount(1);
  await editor.getByLabel('단계 시험').click();
  await expect(after.getByText('문서 고치기')).toHaveCount(0);
  await editor.getByRole('button', { name: '저장', exact: true }).click();
  await expect(status).toHaveText('버전 1 저장, 새 업무부터 적용');

  await editor.getByRole('button', { name: '실행 취소' }).click();
  await expect(status).toHaveText('이전 내용으로 되돌려 버전 2 저장');
  await expect(editor.getByLabel('단계 문서 고치기')).toHaveCount(0);
  await editor.getByRole('button', { name: '실행 취소' }).click();
  await expect(editor.getByLabel('단계 문서 고치기')).toHaveCount(1);

  // Unsaved edits are let go only once confirmed
  await editor.getByLabel('단계 문서 고치기').click();
  await editor.getByRole('textbox', { name: '단계 이름' }).fill('다른 이름');
  await editor.getByRole('button', { name: '변경 버리기' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '변경 버리기' }).click();
  await expect(editor.getByLabel('단계 문서 고치기')).toHaveCount(1);
  await expect(status).toHaveText('고친 샘플, 버전 3');

  await editor.getByRole('button', { name: '원래 샘플로 되돌리기' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '원래 샘플로 되돌리기' }).click();
  await expect(status).toHaveText('원래 샘플로 되돌려 버전 4 저장');
  await expect(editor.getByLabel('단계 문서 고치기')).toHaveCount(0);
  await app.close();
});

test('the step being edited stays in sight in a small window, and a view dragged past every step comes back', async () => {
  const scratch = makeScratch();
  const app = await launchApp(scratch.db);
  const page = await openProject(app, scratch.project);
  await page.getByRole('tab', { name: '워크플로우' }).click();
  const editor = page.getByLabel('워크플로우 편집');
  const inside = (id: string) =>
    editor.evaluate((e, id) => {
      const frame = e.querySelector('.workflow-canvas')!.getBoundingClientRect();
      const r = e.querySelector(`.react-flow__node[data-id="${id}"]`)!.getBoundingClientRect();
      return r.top >= frame.top && r.bottom <= frame.bottom && r.left >= frame.left && r.right <= frame.right;
    }, id);
  await editor.getByLabel('단계 시험').click();
  for (const [w, h] of [
    [460, 900],
    [1000, 640],
    [800, 640],
    [1600, 900],
  ]) {
    await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setSize(w, h), [w, h]);
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(w);
    await expect.poll(() => inside('test'), { message: `${w}x${h}` }).toBe(true);
  }
  // Dragged up by its empty side, out of the canvas and past its edge
  const box = (await editor.locator('.workflow-canvas').boundingBox())!;
  for (let n = 0; n < 3; n++) {
    await page.mouse.move(box.x + 20, box.y + box.height - 10);
    await page.mouse.down();
    await page.mouse.move(box.x + 20, box.y + 10, { steps: 4 });
    await page.mouse.up();
  }
  const seen = () =>
    editor.evaluate((e) => {
      const frame = e.querySelector('.workflow-canvas')!.getBoundingClientRect();
      return [...e.querySelectorAll('.react-flow__node')].some((n) => {
        const r = n.getBoundingClientRect();
        return r.bottom > frame.top && r.top < frame.bottom;
      });
    });
  await expect.poll(seen).toBe(true);

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(460, 900));
  await editor.getByRole('combobox', { name: '워크플로우 고르기' }).click();
  await page.getByRole('option', { name: '문서 작성' }).click();
  await expect(editor.getByLabel('단계 시험')).toHaveCount(0);
  await expect.poll(seen).toBe(true);
  await app.close();
});

test('a version 리드 saves by talk shows in the editor that was already open', async () => {
  const scratch = makeScratch();
  // The rules as 리드 reads them: the crew's steps with their names on screen
  const shipped = JSON.parse(fs.readFileSync(path.join('crew', 'workflows', 'code.json'), 'utf-8'));
  const names = NAMES.workflows.code;
  const steps = shipped.steps.map((st: { id: string }) => ({ ...st, label: names.steps[st.id] }));
  const rules = { ...shipped, label: names.label, steps };
  const app = await launchApp(scratch.db, {
    리드: [
      {
        call: { name: 'change_workflow', input: { kind: 'code', base_version: 0, rules, scope: 'future' } },
        text: '{{result}}',
      },
    ],
  });
  const page = await openProject(app, scratch.project);
  await page.getByRole('tab', { name: '워크플로우' }).click();
  const editor = page.getByLabel('워크플로우 편집');
  await expect(editor.getByRole('button', { name: '저장', exact: true })).toHaveAttribute('title', '버전 0');
  await page.getByRole('tab', { name: '대화' }).click();
  await page.getByLabel('메시지').fill('워크플로우 저장해줘');
  await page.getByLabel('메시지').press('Enter');
  await expect(page.getByText('Saved as version 1.')).toBeVisible();
  await page.getByRole('tab', { name: '워크플로우' }).click();
  await expect(editor.getByRole('button', { name: '저장', exact: true })).toHaveAttribute('title', '버전 1');
  await app.close();
});

test('leaving unsaved edits for another kind asks in the window first', async () => {
  const scratch = makeScratch();
  const app = await launchApp(scratch.db);
  const page = await openProject(app, scratch.project);
  await page.getByRole('tab', { name: '워크플로우' }).click();
  const editor = page.getByLabel('워크플로우 편집');
  await editor.getByRole('button', { name: '단계 추가' }).click();
  const picker = editor.getByRole('combobox', { name: '워크플로우 고르기' });
  const pick = async () => {
    await picker.click();
    await page.getByRole('option', { name: '개선 제안' }).click();
  };
  await pick();
  const ask = page.getByRole('alertdialog', { name: '저장 안 한 변경' });
  await expect(ask).toContainText('저장 안 한 변경이 사라집니다');
  await ask.getByRole('button', { name: '취소' }).click();
  await expect(picker).toContainText('코드 변경');
  await pick();
  await ask.getByRole('button', { name: '바꾸기' }).click();
  await expect(picker).toContainText('개선 제안');
  await expect(ask).toHaveCount(0);
  await app.close();
});

test('switching project with unsaved workflow edits asks first, and staying keeps them', async () => {
  const scratch = makeScratch();
  const other = path.join(path.dirname(scratch.project), 'other');
  fs.mkdirSync(other);
  const app = await launchApp(scratch.db);
  const page = await openProject(app, scratch.project);
  await page.getByRole('tab', { name: '워크플로우' }).click();
  await page.getByRole('button', { name: '단계 추가' }).click();
  const added = page.getByLabel('단계 새 단계');
  await expect(added).toHaveCount(1);

  await answerFolderDialog(app, other);
  await page.getByLabel('프로젝트').click();
  await page.getByRole('option', { name: '폴더 열기…' }).click();
  await page.getByLabel('저장 안 한 변경').getByRole('button', { name: '취소' }).click();
  await expect(page.getByLabel('프로젝트')).toContainText('demo');
  await expect(added).toHaveCount(1);

  await page.getByLabel('프로젝트').click();
  await page.getByRole('option', { name: '폴더 열기…' }).click();
  await page.getByLabel('저장 안 한 변경').getByRole('button', { name: '바꾸기' }).click();
  await expect(page.getByLabel('프로젝트')).toContainText('other');
  await expect(added).toHaveCount(0);
  await app.close();
});

test('arranged rows keep one gap however tall a node is, and a canvas that shrinks fits again from the first step, still readable', async () => {
  const scratch = makeScratch();
  const app = await launchApp(scratch.db);
  const page = await openProject(app, scratch.project);
  await page.getByRole('tab', { name: '워크플로우' }).click();
  const editor = page.getByLabel('워크플로우 편집');
  await editor.getByRole('button', { name: '정렬' }).click();
  const box = (id: string) => editor.locator(`.react-flow__node[data-id="${id}"]`).boundingBox();
  await expect
    .poll(async () => {
      const [a, b, c] = [await box('plan'), await box('plan_review'), await box('develop')];
      return Math.abs(b!.y - (a!.y + a!.height) - (c!.y - (b!.y + b!.height)));
    })
    .toBeLessThan(1);
  // Too small to hold every step readably, the canvas keeps the words legible and starts from the first step
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(460, 900));
  await expect
    .poll(() =>
      editor.evaluate((e) => {
        const frame = e.querySelector('.workflow-canvas')!.getBoundingClientRect();
        const r = e.querySelector('.react-flow__node[data-id="plan"]')!.getBoundingClientRect();
        const zoom = new DOMMatrix(getComputedStyle(e.querySelector('.react-flow__viewport')!).transform).a;
        return (
          r.top >= frame.top &&
          r.bottom <= frame.bottom &&
          r.left >= frame.left &&
          r.right <= frame.right &&
          zoom >= 0.7 - 1e-6
        );
      }),
    )
    .toBe(true);
  await app.close();
});

test('the steps 리드 chose for a task are saved from its window as a workflow, then renamed, copied, and deleted', async () => {
  const scratch = makeScratch();
  const steps = [
    { id: 'look', member: 'researcher', label: '원인 조사', does: '버그의 원인을 찾는다' },
    { id: 'fix', member: 'coder', label: '고치기', does: '버그를 고친다', after: ['look'] },
  ];
  const start = { title: '로그인 버그', request: '로그인 버그 수정', original: '로그인 버그 수정', steps };
  const app = await launchApp(scratch.db, {
    리드: [{ call: { name: 'start_task', input: start }, text: '시작했습니다.' }],
    조사: [{ text: '찾았습니다.', wait: 60_000 }],
  });
  const page = await openProject(app, scratch.project);
  await page.getByLabel('메시지').fill('로그인 버그 고쳐줘');
  await page.getByLabel('메시지').press('Enter');
  await openTask(page, '로그인 버그');
  await page.getByRole('button', { name: '워크플로우로 저장' }).click();
  const ask = page.getByRole('dialog', { name: '워크플로우로 저장' });
  await expect(ask.getByLabel('워크플로우 이름')).toHaveValue('로그인 버그');
  // A sample's name is taken
  await ask.getByLabel('워크플로우 이름').fill('코드 변경');
  await ask.getByRole('button', { name: '저장' }).click();
  await expect(ask.getByRole('alert')).toHaveText('같은 이름의 워크플로우가 있습니다: 코드 변경');
  await ask.getByLabel('워크플로우 이름').fill('버그 고치기');
  await ask.getByLabel('어떤 일에 쓰나요?').fill('버그를 고칠 때');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: '저장한 워크플로우 열기' }).click();

  const editor = page.getByLabel('워크플로우 편집');
  const picker = editor.getByRole('combobox', { name: '워크플로우 고르기' });
  const status = editor.getByRole('status');
  await expect(picker).toContainText('버그 고치기');
  await expect(status).toHaveText('저장한 워크플로우, 버전 1');
  await expect(editor.getByLabel('원인 조사 → 고치기')).toHaveCount(1);

  await editor.getByRole('button', { name: '이름 바꾸기' }).click();
  const rename = page.getByRole('dialog', { name: '이름 바꾸기' });
  await expect(rename.getByLabel('어떤 일에 쓰나요?')).toHaveValue('버그를 고칠 때');
  await rename.getByLabel('워크플로우 이름').fill('급한 버그');
  await page.keyboard.press('Enter');
  await expect(status).toHaveText('이름을 바꿔 버전 2 저장');
  await expect(picker).toContainText('급한 버그');

  // Unsaved edits go into the copy, not into the one they were made on
  await editor.getByLabel('단계 고치기').click();
  await editor.getByRole('textbox', { name: '단계 이름' }).fill('바로 고치기');
  await editor.getByRole('button', { name: '다른 이름으로 저장' }).click();
  await page.keyboard.press('Enter');
  await expect(status).toHaveText('급한 버그 사본을 저장했습니다');
  await expect(editor.getByLabel('단계 바로 고치기')).toHaveCount(1);
  await picker.click();
  await expect(page.getByRole('option')).toHaveCount(6);
  await page.getByRole('option', { name: /급한 버그(?! 사본)/ }).click();
  await expect(editor.getByLabel('단계 고치기')).toHaveCount(1);

  await editor.getByRole('button', { name: '삭제', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '삭제' }).click();
  await expect(picker).toContainText('코드 변경');
  await expect(editor.getByRole('button', { name: '삭제', exact: true })).toHaveCount(0);
  await picker.click();
  await expect(page.getByRole('option')).toHaveCount(5);
  await app.close();
});
