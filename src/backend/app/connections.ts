import { type AgentEngine, DEFAULT_PROVIDER, keyOf, PROVIDERS, type ProviderId } from '../domain/providers';
import type { Say } from '../../shared';
import type { Member, RunOutput } from '../domain/records';
import type { Chat } from './chat';

const IN_USE = 'connection';
const LOCAL_MODEL = 'opencode-local.model';
const LOCAL_PATH = 'opencode-local.path';
// How a run's failure tells that the connection, not the run, is at fault
const BROKEN: Record<string, string> = { login: 'account.noLogin', key: 'account.badKey', billing: 'account.billing' };

// Whether a connection is known to work, from its last check or run, and why not
type State = { state: 'ok' } | { state: 'bad'; why: Say };

const find = (id: ProviderId) => PROVIDERS.find((p) => p.id === id)!;

// The connections the window's connections tab shows, for the whole app: each its own service, and one of them the crew runs on
export class Connections {
  // Nothing is known at start: asking would start Claude Code or OpenCode for nothing
  private known = new Map<ProviderId, State>();
  // How often each was set up anew, so a check or run begun before that is told apart
  private setups = new Map<ProviderId, number>();

  constructor(private chat: Chat) {}

  list() {
    const active = this.active();
    return PROVIDERS.map((p) => ({
      state: this.known.get(p.id)?.state ?? null,
      why: this.whyBad(p.id),
      ...p,
      saved: 'key' in p ? !!this.chat.secrets.read(keyOf(p.id)) : false,
      active: p.id === active,
      model: p.id === 'opencode-local' ? this.localModel() : null,
      path: p.id === 'opencode-local' ? this.openCodePath() : null,
    }));
  }

  private whyBad(id: ProviderId) {
    const known = this.known.get(id);
    return known?.state === 'bad' ? known.why : null;
  }

  private learn(id: ProviderId, now: State) {
    const before = this.known.get(id);
    if (JSON.stringify(before) === JSON.stringify(now)) return;
    this.known.set(id, now);
    this.chat.emit('changed', { topic: 'connections' });
  }

  // What is learned of the connection as it is set up now; once its key, model, or program changes, it no longer counts
  private learner(id: ProviderId) {
    const at = this.setups.get(id);
    return (now: State) => {
      if (this.setups.get(id) === at) this.learn(id, now);
    };
  }

  private forget(id: ProviderId) {
    this.known.delete(id);
    this.setups.set(id, (this.setups.get(id) ?? 0) + 1);
  }

  // Told how a run that starts now ends, which shows whether the connection in use works
  watch() {
    const id = this.active();
    const learn = this.learner(id);
    return (out: RunOutput) => {
      if (out.status === 'done') learn({ state: 'ok' });
      const code = BROKEN[out.cause ?? ''];
      if (code) learn({ state: 'bad', why: { code, engine: out.engine ?? null } });
    };
  }

  private async checked<T extends { ok: true } | { ok: false; error: Say }>(id: ProviderId, check: Promise<T>) {
    const learn = this.learner(id);
    const got = await check;
    learn(got.ok ? { state: 'ok' } : { state: 'bad', why: got.error });
    return got;
  }

  active(): ProviderId {
    const id = this.chat.store.readSetting(IN_USE);
    return PROVIDERS.find((p) => p.id === id)?.id ?? DEFAULT_PROVIDER;
  }

  engine(): AgentEngine {
    return this.active() === 'opencode-local' ? 'opencode' : 'claude';
  }

  // OpenCode is put in use only with a model, which every member runs on but those given one of their own
  model(engine: AgentEngine, member: Pick<Member, 'model' | 'openModel'>) {
    if (engine === 'claude') return member.model;
    const model = member.openModel ?? this.localModel();
    if (!model) throw new Error('OpenCode is in use without a model');
    return model;
  }

  localModel() {
    return this.chat.store.readSetting(LOCAL_MODEL);
  }

  // The OpenCode program the user named, or null to look in the usual places
  openCodePath() {
    return this.chat.store.readSetting(LOCAL_PATH);
  }

  saveOpenCodePath(file: string | null) {
    if (file) this.chat.store.writeSetting(LOCAL_PATH, file);
    else this.chat.store.deleteSetting(LOCAL_PATH);
    this.forget('opencode-local');
    this.chat.emit('changed', { topic: 'connections' });
  }

  openCodeModels() {
    return this.chat.localAgent.models();
  }

  // The key runs go with: the API's while it is in use, none on the subscription, so the two never mix
  key() {
    const p = find(this.active());
    return 'key' in p ? this.chat.secrets.read(keyOf(p.id)) : null;
  }

  use(id: ProviderId) {
    if (id === 'opencode-local') return this.useOpenCode(this.localModel());
    if ('key' in find(id) && !this.chat.secrets.read(keyOf(id))) throw new Error('save the API key first');
    this.chat.store.writeSetting(IN_USE, id);
    this.chat.emit('changed', { topic: 'connections' });
  }

  async useOpenCode(model: string | null) {
    if (!model) return { ok: false, error: { code: 'connect.opencodeChoose' } } as const;
    const catalog = await this.chat.localAgent.models(model);
    if (!catalog.ok) return catalog;
    if (model !== this.localModel()) this.forget('opencode-local');
    this.chat.store.transact(() => {
      this.chat.store.writeSetting(LOCAL_MODEL, model);
      this.chat.store.writeSetting(IN_USE, 'opencode-local');
    });
    this.chat.emit('changed', { topic: 'connections' });
    return { ok: true } as const;
  }

  saveKey(id: ProviderId, key: string) {
    if (!('key' in find(id))) throw new Error(`${id} connects without a key`);
    this.chat.secrets.write(keyOf(id), key);
    this.forget(id);
    this.chat.emit('changed', { topic: 'connections' });
  }

  // A connection in use whose key goes falls back to the subscription rather than running on nothing
  removeKey(id: ProviderId) {
    this.chat.secrets.remove(keyOf(id));
    this.forget(id);
    if (this.active() === id) this.chat.store.writeSetting(IN_USE, DEFAULT_PROVIDER);
    this.chat.emit('changed', { topic: 'connections' });
  }

  async checkOpenCode(model: string | null) {
    if (!model) return { ok: false, error: { code: 'connect.opencodeChoose' } } as const;
    const check = this.chat.localAgent.check(model);
    // A check of another model than the one saved says nothing of the connection the crew runs on
    return model === this.localModel() ? this.checked('opencode-local', check) : check;
  }

  // Asks one connection who it answers as, whether or not it is in use, so a wrong key shows before any work runs on it
  async check(id: ProviderId) {
    if (id === 'opencode-local') return this.checkOpenCode(this.localModel());
    if (!('key' in find(id))) return this.checked(id, this.chat.agent.check(null));
    const key = this.chat.secrets.read(keyOf(id));
    if (!key) return { ok: false, error: { code: 'account.noKey' } } as const;
    return this.checked(id, this.chat.agent.check(key));
  }
}
