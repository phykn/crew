import { useEffect, useRef } from 'react';
import type { CrewMember } from '../../backend/domain/crew';
import type { Step } from '../../backend/domain/workflow';
import { Button } from '../ui/Button';
import { ToggleChip } from '../ui/Chip';
import { Choice } from '../ui/Choice';
import { Checkbox, Input, Label, TextArea } from '../ui/Field';
import { canFollow, reworkOf } from '../steps';
import { t } from '../lang';

// The picked step's settings: what it is and who does it, what to do, when it starts, and whether it may send work back
export function StepSettings({
  step,
  steps,
  members,
  focus,
  onFocused,
  onEdit,
  onRemove,
}: {
  step: Step;
  steps: Step[];
  members: CrewMember[];
  // The field to type in at once: a new step's name, or the instructions a save found missing
  focus: 'name' | 'does' | null;
  onFocused: () => void;
  onEdit: (change: Partial<Step>) => void;
  onRemove: () => void;
}) {
  const name = useRef<HTMLInputElement>(null);
  const does = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!focus) return;
    if (focus === 'name') name.current?.select();
    else does.current?.focus();
    onFocused();
  }, [focus]);
  // Steps that already wait for this one are left out, since the two would wait for each other
  const others = steps.filter((s) => canFollow(s.id, step.id, steps));
  const back = steps.find((s) => s.id === reworkOf(step.id, steps))?.label;

  return (
    <aside className="workflow-side" aria-label={t('wf.step')}>
      <Label text={t('wf.name')}>
        <Input
          ref={name}
          size="md"
          aria-label={t('wf.stepName')}
          value={step.label}
          onChange={(e) => onEdit({ label: e.target.value })}
        />
      </Label>
      <Label text={t('wf.owner')}>
        <Choice
          label={t('wf.ownerRole')}
          wide
          value={step.role}
          options={members
            .filter((m) => m.status === 'hired')
            .map((m) => ({ value: m.key, label: `${m.role} ${m.nickname}` }))}
          onChange={(role) => onEdit({ role })}
        />
      </Label>
      <Label text={t('wf.does')}>
        <TextArea
          ref={does}
          className="side-text"
          aria-label={t('wf.does')}
          placeholder={t('wf.doesHint')}
          value={step.does}
          onChange={(e) => onEdit({ does: e.target.value })}
        />
      </Label>
      {others.length > 0 && (
        <div className="side-group" role="group" aria-label={t('wf.after')}>
          {t('wf.after')}
          <span className="side-chips">
            {others.map((s) => (
              <ToggleChip
                key={s.id}
                checked={step.after.includes(s.id)}
                onChange={() =>
                  onEdit({
                    after: step.after.includes(s.id) ? step.after.filter((a) => a !== s.id) : [...step.after, s.id],
                  })
                }
              >
                {s.label || s.id}
              </ToggleChip>
            ))}
          </span>
        </div>
      )}
      <div className="side-group">
        <Checkbox checked={step.verdict} onChange={(e) => onEdit({ verdict: e.target.checked })}>
          {t('wf.verdict')}
        </Checkbox>
        {step.verdict && (
          <>
            <span className="side-hint">{back ? t('wf.backTo', { back }) : t('wf.connect')}</span>
            <Label text={t('wf.loops')} inline>
              <Input
                size="md"
                type="number"
                className="side-loops"
                aria-label={t('wf.loops')}
                min={1}
                max={9}
                value={step.loops}
                onChange={(e) => onEdit({ loops: Math.min(9, Math.max(1, Number(e.target.value) || 1)) })}
              />
            </Label>
          </>
        )}
      </div>
      <Button tone="danger" className="step-remove" onClick={onRemove}>
        {t('wf.removeStep')}
      </Button>
    </aside>
  );
}
