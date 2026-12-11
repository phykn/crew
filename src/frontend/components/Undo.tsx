import { type ReactNode, useEffect, useState } from 'react';
import { call, follow } from '../api';
import { Confirm } from '../ui/Confirm';
import { say } from '../locale';
import { t } from '../lang';

// Undo for an ended task, offered only when git kept its versions; the question names every file that goes back
export function Undo({
  sessionId,
  taskId,
  title,
  trigger,
}: {
  sessionId: number;
  taskId: number;
  title: string;
  trigger: (open: () => void) => ReactNode;
}) {
  const [files, setFiles] = useState<string[]>([]);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  // What the undo did or why it could not, in the words of its log line
  const [result, setResult] = useState<{ done: boolean; text: string } | null>(null);
  // A task that just stopped keeps its last version a moment later, and a reopened one makes more
  useEffect(
    () =>
      follow(
        () => call('tasks.versions', { id: taskId }),
        (vs) => setFiles(vs.at(-1)?.files ?? []),
        (topic) => topic === 'tasks',
        sessionId,
      ),
    [sessionId, taskId],
  );

  async function undo() {
    setAsking(false);
    setBusy(true);
    const out = await call('tasks.revert', { id: taskId }).catch(() => null);
    setBusy(false);
    if (!out) return setResult({ done: false, text: t('undo.failed') });
    setResult({
      done: out.ok,
      text: say(out.ok ? { code: 'task.reverted', title, restored: out.restored, kept: out.kept } : out.why),
    });
  }

  if (!files.length) return null;
  return (
    <>
      {!result?.done && !busy && trigger(() => setAsking(true))}
      {result && <span className="muted">{result.text}</span>}
      {asking && (
        <Confirm
          label={t('undo.button')}
          text={say({ code: 'confirm.revert', title, files })}
          actions={[{ label: t('undo.button'), danger: true, run: () => void undo() }]}
          onCancel={() => setAsking(false)}
        />
      )}
    </>
  );
}
