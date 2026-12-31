import { useState } from 'react';
import type { Say } from '../../shared';
import { Button } from '../ui/Button';
import { Dialog, DialogActions, DialogClose, DialogTitle } from '../ui/Dialog';
import { Input, Label } from '../ui/Field';
import { say } from '../locale';
import { t } from '../lang';

// Asks what a workflow of the user's own is called and what it is for, before it is saved or renamed
export function NameWorkflow({
  title,
  label: was,
  use: usedFor = '',
  onSave,
  onClose,
}: {
  title: string;
  label: string;
  use?: string;
  // Why it was not saved, if it was not
  onSave: (label: string, use: string) => Promise<Say[] | null>;
  onClose: () => void;
}) {
  const [label, setLabel] = useState(was);
  // A use the app took from the name goes on following it
  const [use, setUse] = useState(usedFor === was ? '' : usedFor);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    const problems = await onSave(label.trim(), use.trim()).finally(() => setBusy(false));
    if (problems) setProblem(problems.map(say).join(' / '));
    else onClose();
  }
  return (
    <Dialog open onClose={onClose} size="sm" label={title}>
      <DialogTitle>{title}</DialogTitle>
      <form
        className="workflow-name"
        onSubmit={(e) => {
          e.preventDefault();
          if (label.trim() && !busy) void save();
        }}
      >
        <Label text={t('wf.label')}>
          <Input size="md" value={label} maxLength={40} onChange={(e) => setLabel(e.target.value)} />
        </Label>
        <Label text={t('wf.use')}>
          <Input size="md" value={use} onChange={(e) => setUse(e.target.value)} />
        </Label>
        <p className="muted">{t('wf.useHint')}</p>
        {problem && (
          <p className="workflow-problem" role="alert">
            {problem}
          </p>
        )}
        <DialogActions>
          <DialogClose>{t('action.cancel')}</DialogClose>
          <Button type="submit" variant="primary" disabled={!label.trim() || busy}>
            {t('action.save')}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
