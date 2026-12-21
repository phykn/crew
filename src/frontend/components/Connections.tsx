import { type FormEvent, useEffect, useState } from 'react';
import type { Account } from '../../backend/domain/providers';
import { call, follow } from '../api';
import { modelLabel, providerName, say } from '../locale';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { Confirm } from '../ui/Confirm';
import { Choice } from '../ui/Choice';
import { Input, Label } from '../ui/Field';
import { t } from '../lang';

type Provider = Awaited<ReturnType<typeof call<'connections.list'>>>[number];

// The connections tab: each service the app can run the crew on, for every project, and the one it runs on now
export function Connections() {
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
      {providers.map((p) =>
        p.id === 'opencode-local' ? (
          <OpenCodeConnection key={p.id} active={p.active} model={p.model} path={p.path} />
        ) : (
          <Connection key={p.id} provider={p} />
        ),
      )}
    </div>
  );
}

function OpenCodeConnection({ active, model, path }: { active: boolean; model: string | null; path: string | null }) {
  const [file, setFile] = useState(path ?? '');
  const [catalog, setCatalog] = useState<Awaited<ReturnType<typeof call<'connections.openCodeModels'>>> | null>(null);
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [result, setResult] = useState<Account | null>(null);
  const label = t('connect.opencode');

  useEffect(() => {
    let current = true;
    call('connections.openCodeModels')
      .catch(() => ({ ok: false, error: { code: 'connect.opencodeFailed' } }) as const)
      .then((catalog) => {
        if (current) setCatalog(catalog);
      });
    return () => {
      current = false;
    };
  }, [refresh]);

  const models = catalog?.ok ? catalog.models : [];
  const choice = models.find(({ id }) => id === (selected || model));
  const act = async (use: boolean) => {
    if (!choice) return;
    setBusy(true);
    try {
      if (use) {
        const result = await call('connections.useOpenCode', { model: choice.id });
        setResult(result.ok ? null : result);
      } else {
        setResult(await call('connections.checkOpenCode', { model: choice.id }));
      }
    } catch {
      setResult({ ok: false, error: { code: 'connect.opencodeFailed' } });
    } finally {
      setBusy(false);
    }
  };

  const reload = () => {
    setCatalog(null);
    setResult(null);
    setRefresh((n) => n + 1);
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

  return (
    <section className="connection" aria-label={label} data-active={active || undefined}>
      <header className="connection-head">
        <h3>{label}</h3>
        {active && <Badge tone="ok">{t('connect.inUse')}</Badge>}
        {(!catalog || busy) && <Badge tone="wait">{t('connect.checking')}</Badge>}
        {!result && catalog && !catalog.ok && <Badge tone="bad">{t('connect.notOk')}</Badge>}
        {result && <Badge tone={result.ok ? 'ok' : 'bad'}>{t(result.ok ? 'connect.ok' : 'connect.notOk')}</Badge>}
        <span className="connection-actions">
          <Button disabled={!catalog || busy} onClick={reload}>
            {t('connect.opencodeRefresh')}
          </Button>
          <Button disabled={!choice || busy} onClick={() => void act(false)}>
            {t('connect.check')}
          </Button>
        </span>
      </header>
      <p className="connection-how" role="status">
        {result
          ? result.ok
            ? t('connect.opencodeOk', { name: modelLabel(result.who) })
            : say(result.error)
          : !catalog
            ? t('connect.opencodePreparing')
            : !catalog.ok
              ? say(catalog.error)
              : active && model
                ? t('connect.opencodeActive', { name: model })
                : t('connect.opencodeHow')}
      </p>
      {catalog?.ok && catalog.plugins.length > 0 && (
        <p className="connection-how">{t('connect.opencodePlugins', { names: catalog.plugins.join(', ') })}</p>
      )}
      <form className="connection-key" onSubmit={savePath}>
        <Label text={t('connect.opencodePath')} className="connection-input">
          <Input
            size="md"
            placeholder={catalog?.ok ? catalog.binary : t('connect.opencodePathAuto')}
            value={file}
            spellCheck={false}
            onChange={(e) => setFile(e.target.value)}
          />
        </Label>
        <Button type="submit" disabled={busy || file.trim() === (path ?? '')}>
          {t('action.save')}
        </Button>
      </form>
      {models.length > 0 && (
        <div className="connection-key">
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
            placeholder={t('connect.opencodeChoose')}
          />
          <Button
            variant="primary"
            disabled={!choice || busy || (active && choice.id === model)}
            onClick={() => void act(true)}
          >
            {t('connect.use')}
          </Button>
        </div>
      )}
    </section>
  );
}

// What a check found, in a line: who answers, and on which plan for a subscription
function found(account: Extract<Account, { ok: true }>, p: Provider) {
  if ('key' in p) return t('connect.keyOk');
  const plan = account.plan
    ? t('connect.plan', { plan: `${account.plan[0].toUpperCase()}${account.plan.slice(1)}` })
    : '';
  const about = [account.who, plan].filter(Boolean).join(', ');
  return t('connect.connected', { means: providerName(p.id).means, about: about ? ` (${about})` : '' });
}

function Connection({ provider: p }: { provider: Provider }) {
  const [key, setKey] = useState('');
  const [account, setAccount] = useState<Account | 'checking' | null>(null);
  const [asking, setAsking] = useState(false);
  const names = providerName(p.id);
  // A check made with a key that is gone says nothing about the connection now
  useEffect(() => setAccount(null), [p.saved]);

  const check = async () => {
    setAccount('checking');
    setAccount(await call('connections.check', { id: p.id }));
  };
  const save = async (e: FormEvent) => {
    e.preventDefault();
    await call('connections.saveKey', { id: p.id, key });
    setKey('');
    // A check made with the old key says nothing about the new one
    setAccount(null);
  };
  const needsKey = 'key' in p && !p.saved;

  return (
    <section className="connection" aria-label={names.label} data-active={p.active || undefined}>
      <header className="connection-head">
        <h3>{names.label}</h3>
        {p.active && <Badge tone="ok">{t('connect.inUse')}</Badge>}
        {account === 'checking' && <Badge tone="wait">{t('connect.checking')}</Badge>}
        {account && account !== 'checking' && (
          <Badge tone={account.ok ? 'ok' : 'bad'}>{account.ok ? t('connect.ok') : t('connect.notOk')}</Badge>
        )}
        <span className="connection-actions">
          {!p.active && (
            <Button disabled={needsKey} onClick={() => void call('connections.use', { id: p.id })}>
              {t('connect.use')}
            </Button>
          )}
          <Button disabled={account === 'checking' || needsKey} onClick={check}>
            {t('connect.check')}
          </Button>
        </span>
      </header>
      <p className="connection-how" role="status">
        {account && account !== 'checking'
          ? account.ok
            ? found(account, p)
            : say(account.error)
          : 'key' in p
            ? p.saved
              ? t('connect.savedKey')
              : t('connect.noKey')
            : t('connect.login', { means: names.means })}
      </p>
      {'key' in p && (
        <form className="connection-key" onSubmit={save}>
          <Input
            type="password"
            size="md"
            className="connection-input"
            aria-label={names.means}
            placeholder={p.saved ? t('connect.newKey') : names.means}
            value={key}
            autoComplete="off"
            onChange={(e) => setKey(e.target.value)}
          />
          <Button type="submit" variant="primary" disabled={!key.trim()}>
            {t('action.save')}
          </Button>
          {p.saved && (
            <Button tone="danger" onClick={() => setAsking(true)}>
              {t('connect.removeKey')}
            </Button>
          )}
        </form>
      )}
      {asking && 'key' in p && (
        <Confirm
          label={t('connect.removeKey')}
          text={t('connect.removeText', { means: names.means }) + (p.active ? t('connect.fallback') : '')}
          actions={[
            {
              label: t('action.remove'),
              danger: true,
              run: () => {
                setAsking(false);
                void call('connections.removeKey', { id: p.id });
              },
            },
          ]}
          onCancel={() => setAsking(false)}
        />
      )}
    </section>
  );
}
