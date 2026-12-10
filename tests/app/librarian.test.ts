import { expect, test, vi } from 'vitest';
import { openChat, reply } from '../support';

// Where the project stands is the git adapter's to read, tested beside it, so this reads no git and waits on nothing timed
test('the librarian only marks where a new project stands, then folds in the commits made since, unless let go', async () => {
  const { store, fake, chat, p } = openChat({ 기록: [reply('정리함')] });
  const head = vi.spyOn(chat.versions, 'head');
  const settled = () => chat.librarian.queues.get(p.id);

  head.mockResolvedValue('first');
  await chat.librarian.catchUp(p.id);
  await settled();
  expect(fake.calls).toEqual([]);

  head.mockResolvedValue('second');
  await chat.librarian.catchUp(p.id);
  await settled();
  expect(fake.calls.map((c) => c.role)).toEqual(['기록']);
  expect(fake.calls[0].prompt).toContain('git log --stat first..second');

  // Nothing new since, so nothing to fold in
  await chat.librarian.catchUp(p.id);
  await settled();
  expect(fake.calls).toHaveLength(1);

  chat.members.fire(store.readMember(p.id, 'librarian').id);
  head.mockResolvedValue('third');
  await chat.librarian.catchUp(p.id);
  await settled();
  expect(fake.calls).toHaveLength(1);
});
