import { type FormEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import type { Account } from '../../backend/domain/providers';
import type { Say } from '../../shared';
import { call, follow } from '../api';
import { type Catalog, forgetModels, keptModels, readingModels, readModels } from '../catalog';
import type { CrewMember } from '../../backend/domain/crew';
import { modelLabel, providerName, say } from '../locale';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { Confirm } from '../ui/Confirm';
import { Choice } from '../ui/Choice';
import { Input, Label } from '../ui/Field';
import { Fold } from '../ui/Fold';
import { t } from '../lang';
import { MemberDot } from './Icons';
import { ModelPicker, useSharedModel } from './ModelPicker';

type Provider = Awaited<ReturnType<typeof call<'connections.list'>>>[number];

const KEYS_PAGE = 'https://platform.claude.com/settings/keys';

// The connections tab: each service the app can run the crew on, for every project, and the one it runs on now
export function Connections({ members }: { members: CrewMember[] }) {
  const [providers, setProviders] = useState<Provider[]>([]);
  useEffect(
    () =>
      follow(
        () => call('connections.list'),
        setProviders,
        (t) => t === 'connections',
      ),
    [],
  );
  return (
    <div className="connections">
      {providers.length > 0 && <p className="connections-intro">{t('connect.intro')}</p>}
      {providers.map((p) =>
        p.id === 'opencode-local' ? (
          <OpenCodeConnection key={p.id} provider={p} />
        ) : 'key' in p ? (
          <KeyConnection key={p.id} provider={p} />
        ) : (
          <LoginConnection key={p.id} provider={p} />
        ),
      )}
      {members.length > 0 && <CrewModels members={members} />}
    </div>
  );
}

// Who runs on which model, side by side, since what matters is that a check does not run on its maker's
function CrewModels({ members }: { members: CrewMember[] }) {
  const shared = useSharedModel();
  return (
    <section className="connection" aria-label={t('model.title')}>
      <header className="connection-head">
        <h3>{t('model.title')}</h3>
      </header>
      <p className="connection-how">{t(shared ? 'model.howShared' : 'model.how')}</p>
      <ul className="crew-models">
        {members
          .filter((m) => m.status === 'hired' && !m.temp)
          .map((m) => (
            <li key={m.id}>
              <MemberDot base={m.base} />
              <span className="crew-model-who">{m.role}</span>
              <ModelPicker member={m} shared={shared} />
            </li>
          ))}
      </ul>
    </section>
  );
}

// One service: its name and state, who should pick it, and what to do with it now. The status keeps its line while
// there is nothing to say, so nothing moves when there is
function Card({
  provider: p,
  label,
  busy,
  status,
  children,
}: {
  provider: Provider;
  label: string;
  busy: boolean;
  status: string;
  children: ReactNode;
}) {
  return (
    <section className="connection" aria-label={label} data-active={p.active || undefined}>
      <header className="connection-head">
        <h3>{label}</h3>
        {p.active && <Badge>{t('connect.inUse')}</Badge>}
        {busy ? (
          <Badge tone="wait">{t('connect.checking')}</Badge>
        ) : p.state ? (
          <Badge tone={p.state}>{t(p.state === 'ok' ? 'connect.ok' : 'connect.notOk')}</Badge>
        ) : null}
      </header>
      <p className="connection-how">{t(`connect.for.${p.id}`)}</p>
      <p className={`connection-status${!busy && p.state === 'bad' ? ' bad' : ''}`} role="status">
        {status}
      </p>
      {children}
    </section>
  );
}

// The one check behind both: the service in use is checked where it stands, and another is taken up only once it
// answers, so the crew never leaves a connection that works for one that does not
function useCheck(p: Provider) {
  const [busy, setBusy] = useState(false);
  const [found, setFound] = useState<Extract<Account, { ok: true }> | null>(null);
  const run = async (use: boolean) => {
    setBusy(true);
    try {
      const account = await call('connections.check', { id: p.id });
      setFound(account.ok ? account : null);
      if (account.ok && use) await call('connections.use', { id: p.id });
    } finally {
      setBusy(false);
    }
  };
  return { busy, found: p.state === 'ok' ? found : null, run };
}

function CheckButton({ provider: p, busy, onClick }: { provider: Provider; busy: boolean; onClick: () => void }) {
  return (
    <Button
      // Green while it is the thing to do next: what is in use is not known to work yet
      variant={p.state === 'ok' ? 'secondary' : 'primary'}
      disabled={busy}
      onClick={onClick}
    >
      {t('connect.check')}
    </Button>
  );
}

const why = (p: Provider) => (p.why ? say(p.why as Say) : '');

function LoginConnection({ provider: p }: { provider: Provider }) {
  const { busy, found, run } = useCheck(p);
  const names = providerName(p.id);
  const plan = found?.plan ? t('connect.plan', { plan: `${found.plan[0].toUpperCase()}${found.plan.slice(1)}` }) : '';
  const about = [found?.who, plan].filter(Boolean).join(', ');
  const status = busy
    ? t('connect.checkingLogin')
    : p.state === 'bad'
      ? why(p)
      : found
        ? t('connect.connected', { means: names.means, about: about ? ` (${about})` : '' })
        : p.state === 'ok'
          ? t('connect.works')
          : p.active
            ? t('connect.unchecked')
            : '';
  return (
    <Card provider={p} label={names.label} busy={busy} status={status}>
      <div className="connection-act">
        {p.active ? (
          <CheckButton provider={p} busy={busy} onClick={() => void run(false)} />
        ) : (
          <Button variant="primary" disabled={busy} onClick={() => void run(true)}>
            {t('connect.use')}
          </Button>
        )}
      </div>
    </Card>
  );
}

function KeyConnection({ provider: p }: { provider: Provider }) {
  const [key, setKey] = useState('');
  const [replacing, setReplacing] = useState(false);
  const [asking, setAsking] = useState(false);
  const { busy, found, run } = useCheck(p);
  const names = providerName(p.id);
  // A key known to be wrong has nothing left to do but be replaced
  const wrong = (p.why as Say | null)?.code === 'account.badKey';
  const typing = !p.saved || replacing || wrong;

  const save = async (e: FormEvent) => {
    e.preventDefault();
    await call('connections.saveKey', { id: p.id, key });
    setKey('');
    setReplacing(false);
    await run(!p.active);
  };
  const status = busy
    ? t('connect.checkingKey')
    : p.state === 'bad'
      ? why(p)
      : found
        ? t('connect.keyOk')
        : p.state === 'ok'
          ? t('connect.works')
          : p.saved
            ? t('connect.savedKey')
            : t('connect.noKey');
  return (
    <Card provider={p} label={names.label} busy={busy} status={status}>
      {typing ? (
        <form className="connection-act" onSubmit={save}>
          <Input
            type="password"
            size="md"
            className="connection-input"
            aria-label={names.means}
            placeholder={p.saved ? t('connect.newKey') : names.means}
            value={key}
            autoFocus={replacing}
            autoComplete="off"
            onChange={(e) => setKey(e.target.value)}
          />
          <Button type="submit" variant="primary" disabled={busy || !key.trim()}>
            {t(p.active ? 'action.save' : 'connect.saveUse')}
          </Button>
        </form>
      ) : (
        <div className="connection-act">
          {p.active ? (
            <CheckButton provider={p} busy={busy} onClick={() => void run(false)} />
          ) : (
            <Button variant="primary" disabled={busy} onClick={() => void run(true)}>
              {t('connect.use')}
            </Button>
          )}
        </div>
      )}
      <div className="connection-more">
        {typing && (
          <Button variant="link" onClick={() => void call('link.open', { url: KEYS_PAGE })}>
            {t('connect.getKey')}
          </Button>
        )}
        {p.saved && (
          <>
            {!wrong && (
              <Button variant="link" onClick={() => setReplacing(!replacing)}>
                {t(replacing ? 'connect.keepKey' : 'connect.newKey')}
              </Button>
            )}
            <Button variant="link" tone="danger" onClick={() => setAsking(true)}>
              {t('connect.removeKey')}
            </Button>
          </>
        )}
      </div>
      {asking && (
        <Confirm
          label={t('connect.removeKey')}
          text={t('connect.removeText', { means: names.means }) + (p.active ? t('connect.fallback') : '')}
          actions={[
            {
              label: t('action.remove'),
              danger: true,
              run: () => {
                setAsking(false);
                setReplacing(false);
                void call('connections.removeKey', { id: p.id });
              },
            },
          ]}
          onCancel={() => setAsking(false)}
        />
      )}
    </Card>
  );
}

// What stands in the way when the program itself is at fault, which naming another one puts right
const WRONG_PROGRAM = ['connect.opencodeMissing', 'connect.opencodeExe', 'connect.opencodeVersion'];

function OpenCodeConnection({ provider: p }: { provider: Provider }) {
  const { active, model, path } = p;
  const [file, setFile] = useState(path ?? '');
  const [catalog, setCatalog] = useState<Catalog | 'reading' | null>(
    () => keptModels() ?? (readingModels() ? 'reading' : null),
  );
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Account | null>(null);
  const [placing, setPlacing] = useState(false);
  const label = t('connect.opencode');

  // Only for whoever runs on it: opening the tab must not start a program the user may never use
  useEffect(() => {
    if (!keptModels() && (active || readingModels())) return show();
  }, [active]);

  // Naming another program while one is still being read leaves the first one's answer behind
  const latest = useRef<Promise<Catalog> | null>(null);
  function show() {
    const now = readModels();
    latest.current = now;
    setCatalog('reading');
    void now.then((got) => {
      if (latest.current !== now) return;
      setCatalog(got);
      if (!got.ok && WRONG_PROGRAM.includes(got.error.code)) setPlacing(true);
    });
    return () => {
      latest.current = null;
    };
  }
  const reload = () => {
    forgetModels();
    setResult(null);
    show();
  };

  const got = catalog === 'reading' ? null : catalog;
  const models = got?.ok ? got.models : [];
  const choice = models.find(({ id }) => id === (selected || model));
  const act = async (use: boolean) => {
    if (!choice) return;
    setBusy(true);
    setResult(null);
    try {
      if (use) {
        const used = await call('connections.useOpenCode', { model: choice.id });
        if (!used.ok) setResult(used);
      } else setResult(await call('connections.checkOpenCode', { model: choice.id }));
    } catch {
      setResult({ ok: false, error: { code: 'connect.opencodeFailed' } });
    } finally {
      setBusy(false);
    }
  };
  // An empty field goes back to looking in the usual places
  const savePath = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await call('connections.saveOpenCodePath', { path: file.trim() });
      reload();
    } catch {
      setResult({ ok: false, error: { code: 'connect.opencodePathBad' } });
    }
  };

  const failed = result && !result.ok ? result.error : got && !got.ok ? got.error : (p.why as Say | null);
  const inUse = active && choice?.id === model;
  const status =
    catalog === 'reading'
      ? t('connect.opencodePreparing')
      : busy
        ? t('connect.opencodeAsking')
        : failed
          ? say(failed)
          : result?.ok
            ? t('connect.opencodeOk', { name: modelLabel(result.who) })
            : active && model
              ? t('connect.opencodeActive', { name: choice?.name ?? model })
              : t(got ? 'connect.opencodeHow' : 'connect.opencodeShowHow');
  return (
    <Card
      provider={{ ...p, state: failed ? 'bad' : p.state }}
      label={label}
      busy={busy || catalog === 'reading'}
      status={status}
    >
      {catalog === 'reading' || models.length > 0 ? (
        <fieldset className="connection-act" disabled={busy || !got}>
          <Choice
            value={choice?.id ?? ''}
            onChange={(value) => {
              setSelected(value);
              setResult(null);
            }}
            options={models.map(({ id, provider, name, vision }) => ({
              value: id,
              label: `${name} · ${provider}`,
              hint: t(vision ? 'connect.opencodeVision' : 'connect.opencodeText'),
            }))}
            label={t('connect.opencodeModel')}
            placeholder={t(got ? 'connect.opencodeChoose' : 'connect.opencodeReading')}
          />
          {inUse ? (
            <CheckButton provider={p} busy={busy} onClick={() => void act(false)} />
          ) : (
            <Button variant="primary" disabled={!choice} onClick={() => void act(true)}>
              {t('connect.use')}
            </Button>
          )}
        </fieldset>
      ) : (
        <div className="connection-act">
          <Button variant="primary" onClick={reload}>
            {t(got ? 'connect.opencodeAgain' : 'connect.opencodeShow')}
          </Button>
        </div>
      )}
      {got?.ok && got.plugins.length > 0 && (
        <p className="connection-how">{t('connect.opencodePlugins', { names: got.plugins.join(', ') })}</p>
      )}
      <div className="connection-more">
        {models.length > 0 && (
          <Button variant="link" disabled={busy} onClick={reload}>
            {t('connect.opencodeRefresh')}
          </Button>
        )}
        <Fold className="connection-place" label={t('connect.opencodePath')} open={placing} onOpenChange={setPlacing}>
          <form className="connection-act" onSubmit={savePath}>
            <Label text={t('connect.opencodePathHow')} className="connection-input">
              <Input
                size="md"
                aria-label={t('connect.opencodePath')}
                placeholder={got?.ok ? got.binary : t('connect.opencodePathAuto')}
                value={file}
                spellCheck={false}
                onChange={(e) => setFile(e.target.value)}
              />
            </Label>
            <Button type="submit" disabled={busy || file.trim() === (path ?? '')}>
              {t('action.save')}
            </Button>
          </form>
        </Fold>
      </div>
    </Card>
  );
}
