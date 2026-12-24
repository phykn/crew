import { type ReactNode, useState } from 'react';
import type { TaskResult } from '../../backend/app/tasks';
import { call } from '../api';
import { Confirm } from '../ui/Confirm';
import { say } from '../locale';
import { t } from '../lang';

// Undo for an ended task and, once undone, taking the undo back, offered only when git kept its versions; the question
// names every file that moves
export function Undo({
  title,
  result,
  trigger,
}: {
  title: string;
  result: TaskResult | undefined;
  trigger: (open: () => void, label: string) => ReactNode;
}) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  // Why it could not be done, or which files stayed as they were; that it was done shows on the report itself
  const [note, setNote] = useState<string | null>(null);
  if (!result?.kept || !result.files.length) return null;
  const { taskId, files, undone } = result;
  const label = t(undone ? 'undo.back' : 'undo.button');

  async function move() {
    setAsking(false);
    setBusy(true);
    setNote(null);
    const out = await call(undone ? 'tasks.putBack' : 'tasks.revert', { id: taskId }).catch(() => null);
    setBusy(false);
    if (!out) return setNote(t(undone ? 'undo.backFailed' : 'undo.failed'));
    if (!out.ok) return setNote(say(out.why));
    if (out.kept.length || !out.restored.length)
      setNote(say({ code: undone ? 'task.remade' : 'task.reverted', title, restored: out.restored, kept: out.kept }));
  }

  return (
    <>
      {!busy && trigger(() => setAsking(true), label)}
      {note && (
        <span className="muted" role="status">
          {note}
        </span>
      )}
      {asking && (
        <Confirm
          label={label}
          text={say({ code: undone ? 'confirm.remake' : 'confirm.revert', title, files })}
          actions={[{ label, danger: !undone, run: () => void move() }]}
          onCancel={() => setAsking(false)}
        />
      )}
    </>
  );
}
