import './Steps.css';
import './VisuallyHidden.css';
import { t } from '../lang';

export type StepMark = { id: string; label: string; state: 'done' | 'work' | 'back' | 'left' };

// The way through a job as marks on a line: done, under way, sent back, and still to come; each says its step when pointed at
export function Steps({ label, steps }: { label: string; steps: StepMark[] }) {
  return (
    <ol className="ui-steps" aria-label={label}>
      {steps.map((s) => (
        <li key={s.id} className="ui-step" data-state={s.state} title={`${s.label}: ${t(`steps.${s.state}`)}`}>
          <span className="ui-sr-only">
            {s.label}: {t(`steps.${s.state}`)}
          </span>
        </li>
      ))}
    </ol>
  );
}
