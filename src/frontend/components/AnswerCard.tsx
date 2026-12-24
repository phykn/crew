import { memo, useState } from 'react';
import type { Question } from '../../backend/domain/records';
import { CANCEL } from '../../backend/domain/answers';
import { call } from '../api';
import { answerLabel, say } from '../locale';
import { Button } from '../ui/Button';
import { Input } from '../ui/Field';
import { t } from '../lang';
import { still } from '../stick';
import { Inline } from './Markdown';

// A card pushed up by a long conversation comes back into view with its first option ready to pick
export function showCard(id: number) {
  const card = document.querySelector<HTMLElement>(`[data-question="${id}"]`);
  card?.scrollIntoView({ block: 'center', behavior: still() ? 'instant' : 'smooth' });
  card?.querySelector<HTMLElement>('button')?.focus({ preventScroll: true });
}

// Stands where the command goes while the sentence around it is worded, so it can be drawn as code of any length
const HOLE = '\u0000';

// What the card asks; the command, address, or file an approval is about is shown whole, in a box that scrolls
function Prompt({ question }: { question: Question }) {
  const what = question.say.code === 'card.approval' ? String(question.say.what ?? '') : '';
  const [before, after = ''] = say(what ? { ...question.say, what: HOLE } : question.say).split(`\n${HOLE}\n`);
  return (
    <div className="answer-prompt">
      <Inline text={before} plain />
      {what && (
        // Focusable, so the keyboard can scroll it
        <pre className="answer-what" tabIndex={0}>
          <code>{what}</code>
        </pre>
      )}
      <Inline text={after} plain />
    </div>
  );
}

export const AnswerCard = memo(function AnswerCard({ question }: { question: Question; lang: string }) {
  // The pick shows at once, before the record comes back with it
  const [picked, setPicked] = useState<string | null>(null);
  const [words, setWords] = useState('');
  const answer = question.answer ?? picked;
  // A choice's options are the asker's own words, which may happen to match an answer code
  const label = (o: string) => (question.kind === 'approval' || o === CANCEL ? answerLabel(o) : o);
  const pick = (choice: string) => {
    setPicked(choice);
    // A pick the record refused shows the options again
    call('questions.answer', { id: question.id, choice }).catch(() => setPicked(null));
  };
  return (
    <div
      className="answer-card"
      role="group"
      aria-label={answer === null ? t('task.needsAnswer') : undefined}
      data-question={question.id}
      data-answered={answer !== null || undefined}
    >
      <Prompt question={question} />
      {answer !== null ? (
        <p className="answer-result" role="status">
          ✓ {label(answer)}
        </p>
      ) : (
        <div className="answer-options">
          {question.options.map((o, i) => (
            <Button
              key={i}
              size="lg"
              wrap
              className="answer-option"
              // Only an approval's last option, allow, is the one to lean on; a choice's options weigh the same
              variant={question.kind === 'approval' && i === question.options.length - 1 ? 'primary' : 'secondary'}
              onClick={() => pick(o)}
            >
              {label(o)}
            </Button>
          ))}
          {/* 통역's own card takes what is typed in the message box; another member's takes words only here */}
          {question.say.code === 'card.ask' ? (
            <p className="answer-hint">{t('chat.freeHint')}</p>
          ) : (
            !!question.payload.free && (
              <form
                className="answer-words"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (words.trim()) pick(words.trim());
                }}
              >
                <Input
                  size="md"
                  value={words}
                  placeholder={t('chat.ownWords')}
                  aria-label={t('chat.ownWords')}
                  onChange={(e) => setWords(e.target.value)}
                />
                <Button type="submit" disabled={!words.trim()}>
                  {t('task.answer')}
                </Button>
              </form>
            )
          )}
        </div>
      )}
    </div>
  );
});
