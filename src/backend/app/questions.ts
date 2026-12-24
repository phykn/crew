import type { Question } from '../domain/records';
import type { Say } from '../../shared';
import type { ConversationRecords, Feed } from './ports';
import { CANCEL } from '../domain/answers';

// Questions the interpreter puts to the user as answer cards under its message; a waiting run resumes when the user answers
export class Questions {
  waiters = new Map<number, (answer: string) => void>();

  constructor(
    public store: ConversationRecords,
    public emit: Feed,
  ) {}

  ask(q: Omit<Question, 'id' | 'answer'>): Promise<string> {
    const id = this.store.addQuestion(q);
    this.store.addMessage(q.sessionId, 'secretary', '', id);
    // The waiter is in place before anyone hears of the card, so an instant answer is not lost
    const answered = new Promise<string>((resolve) => this.waiters.set(id, resolve));
    this.emit('changed', { topic: 'messages', sessionId: q.sessionId });
    this.emit('notify', { sessionId: q.sessionId, questionId: id, say: q.say });
    return answered;
  }

  // A pick-one card that belongs to no task, such as which task the user meant
  choose(sessionId: number, say: Say, options: string[]) {
    return this.ask({ sessionId, taskId: null, kind: 'choice', say, options, payload: {} });
  }

  answer(id: number, choice: string) {
    const q = this.store.readQuestion(id);
    if (q.answer !== null) throw new Error('this question was already answered');
    // A decision may have an answer nobody listed; an approval never does
    const own = q.payload.free === true ? choice.trim() : '';
    if (!q.options.includes(choice) && !own) throw new Error(`"${choice}" is not one of the options`);
    this.settle(id, q.sessionId, q.options.includes(choice) ? choice : own);
  }

  // The user's own words, said in the chat, answer the question the interpreter has open and close its other pick-one
  // cards, which wait on nothing the words could be; true when a card took them. Null is a message no card can take
  settleWith(sessionId: number, words: string | null) {
    const asked = this.store
      .listOpenQuestions(sessionId)
      .filter((q) => q.taskId === null && q.kind === 'choice' && this.waiters.has(q.id));
    const card = asked.findLast((q) => q.say.code === 'card.ask');
    const taken = words !== null && !!card;
    for (const q of asked) if (!taken || q !== card) this.cancel(q.id);
    if (taken) this.settle(card.id, sessionId, words);
    return taken;
  }

  // A card whose asker is gone, such as the interpreter's stopped answer: closed, so the chat no longer waits on it
  cancel(id: number) {
    this.settle(id, this.store.readQuestion(id).sessionId, CANCEL);
  }

  settle(id: number, sessionId: number, answer: string) {
    this.store.answerQuestion(id, answer);
    this.emit('changed', { topic: 'messages', sessionId });
    this.waiters.get(id)?.(answer);
    this.waiters.delete(id);
  }
}
