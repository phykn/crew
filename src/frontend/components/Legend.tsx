import { type CSSProperties, useEffect, useRef, useState } from 'react';
import type { CrewMember } from '../../backend/domain/crew';
import { type Args, call } from '../api';
import { Fold } from '../ui/Fold';
import { Label } from '../ui/Field';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { Confirm } from '../ui/Confirm';
import { Dialog, DialogActions, DialogClose, DialogHead, DialogTitle } from '../ui/Dialog';
import { Input } from '../ui/Field';
import { Switch } from '../ui/Switch';
import { Markdown } from './Markdown';
import { ModelPicker, modelOf, useSharedModel } from './ModelPicker';
import { Permissions } from './Permissions';
import { t } from '../lang';
import { doing } from '../locale';
import type { CampNow } from './CampSide';
import { COLORS } from '../crew';

// A window this narrow leaves a camp that an open legend would mostly cover
const NARROW = '(max-width: 1000px)';

type Definition = Awaited<ReturnType<typeof call<'members.definition'>>> & { id: number };

// What matters at a glance (who, which model, hired or not) shows in the row; everything else opens from it
export function Legend({
  members,
  state,
  open: left,
  opened,
  onOpened,
  onMemory,
}: {
  members: CrewMember[];
  state: CampNow | null;
  // As the user left it; undefined until they fold or unfold it
  open?: boolean;
  // The member whose dialog is open
  opened: number | null;
  onOpened: (memberId: number | null) => void;
  onMemory: (memberId: number) => void;
}) {
  // A narrow window starts folded, and folding there is for the moment; the choice made in a wide one is kept
  const choice = useRef(left ?? true);
  const [open, setOpen] = useState(() => choice.current && !matchMedia(NARROW).matches);
  useEffect(() => {
    const narrow = matchMedia(NARROW);
    const follow = () => setOpen(choice.current && !narrow.matches);
    narrow.addEventListener('change', follow);
    return () => narrow.removeEventListener('change', follow);
  }, []);
  function fold(next: boolean) {
    setOpen(next);
    if (matchMedia(NARROW).matches) return;
    choice.current = next;
    void call('view.write', { legend: next });
  }
  const [shown, setShown] = useState<Definition | null>(null);
  useEffect(() => {
    if (opened === null) return setShown(null);
    let live = true;
    void call('members.definition', { id: opened }).then((d) => live && setShown({ ...d, id: opened }));
    return () => {
      live = false;
    };
  }, [opened]);
  const [resetting, setResetting] = useState(false);
  const shared = useSharedModel();
  const current = members.find((m) => m.id === shown?.id);

  // What a member is at, in place of the model while it lasts
  const now = (m: CrewMember) => {
    if (state?.waiting[m.key]) return t('legend.asks');
    const work = state?.working[m.key];
    return work && ('step' in work ? work.step : doing(work));
  };

  function update(m: CrewMember, change: Omit<Args<'members.update'>, 'id'>) {
    call('members.update', { id: m.id, ...change });
  }

  // The question comes first: until it is answered, whoever works may have to stop for it too
  const cards = new Set(Object.values(state?.waiting ?? {})).size;
  const busy = Object.keys(state?.working ?? {}).filter((key) => !state!.waiting[key]).length;

  return (
    <div className="legend">
      <Fold
        size="lg"
        label={
          <>
            {t('legend.crew')}{' '}
            {cards ? (
              <Badge tone="wait">{t('legend.waiting', { n: cards })}</Badge>
            ) : busy ? (
              <Badge tone="ok">{t('legend.working', { n: busy })}</Badge>
            ) : (
              <Badge>{t('legend.hired', { n: members.filter((m) => m.status === 'hired').length })}</Badge>
            )}
          </>
        }
        open={open}
        onOpenChange={fold}
      >
        <ul className="legend-list">
          {members.map((m) => (
            <li key={m.id}>
              <Button
                variant="row"
                size="md"
                tone={m.status === 'unhired' ? 'muted' : undefined}
                className="legend-row"
                data-unhired={m.status === 'unhired' || undefined}
                aria-label={t('legend.settings', { role: m.role })}
                aria-description={now(m)}
                title={now(m) && modelOf(m, shared)}
                onClick={() => onOpened(m.id)}
              >
                {/* The dot wears the person's name tag color, so a row and a tag in the camp read as one person */}
                <span
                  className="hired-dot"
                  aria-hidden="true"
                  style={COLORS[m.base] ? ({ '--tag': COLORS[m.base] } as CSSProperties) : undefined}
                />
                <span className="role">{m.role}</span>
                <span className="nick">{m.nickname}</span>
                {state?.waiting[m.key] ? (
                  <span>
                    <Badge tone="wait">{now(m)}</Badge>
                  </span>
                ) : (
                  <span className="model-tag" data-work={!!now(m) || undefined}>
                    {now(m) ?? (m.status === 'hired' ? modelOf(m, shared) : t('legend.unhired'))}
                  </span>
                )}
              </Button>
            </li>
          ))}
        </ul>
      </Fold>
      <Dialog open={opened !== null && !!shown} onClose={() => onOpened(null)} keepFocus>
        <DialogHead>
          <DialogTitle>{shown?.role}</DialogTitle>
        </DialogHead>
        {current && (
          <div className="member-basics">
            {/* Each control says what it is, as the rows below do; the box alone could be any name */}
            <Label inline text={t('legend.name')}>
              <Nickname member={current} onSave={(nickname) => update(current, { nickname })} />
            </Label>
            <Label inline text={t('legend.modelField')}>
              <ModelPicker member={current} shared={shared} />
            </Label>
            {!current.kept && (
              <Label inline text={t('legend.hire')} className="hire">
                <Switch
                  checked={current.status === 'hired'}
                  label={t('legend.hireRole', { role: current.role })}
                  onChange={(on) => update(current, { status: on ? 'hired' : 'unhired' })}
                />
              </Label>
            )}
          </div>
        )}
        <p className="member-hint">{t('model.how')}</p>
        {shown && <Permissions memberId={shown.id} />}
        {/* The instructions are the model's own prompt, kept in English; few people need to read them */}
        <Fold label={t('legend.instructions')} className="def-fold">
          <Markdown className="def-body" text={shown?.instructions ?? ''} />
        </Fold>
        <DialogActions>
          <Button className="member-reset" onClick={() => setResetting(true)}>
            {t('legend.reset')}
          </Button>
          <Button
            onClick={() => {
              onMemory(shown!.id);
              onOpened(null);
            }}
          >
            {t('tab.memory')}
          </Button>
          <DialogClose />
        </DialogActions>
        {resetting && current && (
          <Confirm
            label={t('legend.reset')}
            text={t('legend.resetText')}
            actions={[
              {
                label: t('legend.resetDo'),
                danger: true,
                run: async () => {
                  setResetting(false);
                  await call('members.reset', { id: current.id });
                },
              },
            ]}
            onCancel={() => setResetting(false)}
          />
        )}
      </Dialog>
    </div>
  );
}

function Nickname({ member, onSave }: { member: CrewMember; onSave: (n: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const save = () => {
    const next = draft?.trim();
    setDraft(null);
    if (next && next !== member.nickname) onSave(next);
  };
  return (
    <Input
      size="md"
      className="nickname"
      aria-label={t('legend.nickname', { role: member.role })}
      value={draft ?? member.nickname}
      maxLength={12}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={save}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.currentTarget.blur();
        if (e.key === 'Escape') setDraft(null);
      }}
    />
  );
}
