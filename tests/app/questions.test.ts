import { expect, test } from 'vitest';
import { openChat } from '../support';

test('a card resumes its asker once answered, takes one of its options once, and a cancel closes it', async () => {
  const { store, chat, s } = openChat();
  const asked = chat.questions.choose(s.id, { code: 'card.ask', question: 'which?' }, ['a', 'b']);
  const [id] = store.openQuestionIds(s.id, null);
  expect(store.listMessages(s.id).at(-1)!.question!.id).toBe(id);
  expect(() => chat.questions.answer(id, 'c')).toThrow('not one of the options');
  chat.questions.answer(id, 'b');
  await expect(asked).resolves.toBe('b');
  expect(() => chat.questions.answer(id, 'a')).toThrow('already answered');

  const dropped = chat.questions.choose(s.id, { code: 'card.ask', question: 'again?' }, ['a', 'b']);
  chat.questions.cancel(store.openQuestionIds(s.id, null)[0]);
  await expect(dropped).resolves.toBe('cancel');
  expect(store.openQuestionIds(s.id, null)).toEqual([]);
});
