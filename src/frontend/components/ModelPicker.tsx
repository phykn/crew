import { useEffect, useState } from 'react';
import type { CrewMember } from '../../backend/domain/crew';
import { MODELS } from '../../shared';
import { type Args, call, follow } from '../api';
import { readModels, useModels } from '../catalog';
import { t } from '../lang';
import { modelLabel } from '../locale';
import { Choice } from '../ui/Choice';

// The strongest model first
const CLAUDE = [...MODELS].reverse().map((m) => ({ value: m as string, label: modelLabel(m) }));
// Stands for the model picked in the Connect tab, which a member without its own runs on
const SHARED = 'shared';

// The OpenCode model the crew shares while it runs on OpenCode; null on Claude
export function useSharedModel() {
  const [model, setModel] = useState<string | null>(null);
  useEffect(
    () =>
      follow(
        async () => (await call('connections.list')).find((p) => p.id === 'opencode-local' && p.active)?.model ?? null,
        setModel,
        (topic) => topic === 'connections',
      ),
    [],
  );
  return model;
}

export const modelOf = (m: CrewMember, shared: string | null) => modelLabel(shared ? (m.openModel ?? shared) : m.model);

// Which model one member runs on: one of Claude's, or on OpenCode the shared one or any other it offers
export function ModelPicker({ member, shared }: { member: CrewMember; shared: string | null }) {
  const models = useModels();
  useEffect(() => {
    if (shared && !models) void readModels();
  }, [shared, models]);
  const update = (change: Pick<Args<'members.update'>, 'model' | 'openModel'>) =>
    void call('members.update', { id: member.id, ...change });
  const label = t('legend.model', { role: member.role });
  if (!shared)
    return (
      <Choice
        label={label}
        value={member.model}
        options={CLAUDE}
        onChange={(model) => update({ model: model as (typeof MODELS)[number] })}
      />
    );
  const own = member.openModel;
  const options = (models ?? []).map((m) => ({ value: m.id, label: `${m.name} · ${m.provider}` }));
  // One the catalog no longer offers, or before it is read, still shows as what is picked
  if (own && !options.some((o) => o.value === own)) options.unshift({ value: own, label: modelLabel(own) });
  return (
    <Choice
      label={label}
      value={own ?? SHARED}
      options={[{ value: SHARED, label: t('model.shared') }, ...options]}
      onChange={(id) => update({ openModel: id === SHARED ? null : id })}
    />
  );
}
