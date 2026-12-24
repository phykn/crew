import { expect, test } from 'vitest';
import { giveBack, readDraft, writeDraft } from '../../src/frontend/drafts';

const PICTURE = { mediaType: 'image/png', data: 'x' } as const;

test('a draft stays with its own session', () => {
  writeDraft(1, { text: '하나' });
  expect(readDraft(1).text).toBe('하나');
  expect(readDraft(2)).toEqual({ text: '', images: [], note: null });
});

test('a refused message comes back before what was typed since, with its pictures and the reason', () => {
  writeDraft(3, { text: '그 뒤에 쓴 말' });
  giveBack(3, '못 간 말', [PICTURE], { key: 'chat.sendFailed' });
  expect(readDraft(3)).toEqual({
    text: '못 간 말\n\n그 뒤에 쓴 말',
    images: [PICTURE],
    note: { key: 'chat.sendFailed' },
  });
});
