import { type AgentEngine, DEFAULT_PROVIDER, keyOf, PROVIDERS, type ProviderId } from '../domain/providers';
import type { Chat } from './chat';

const IN_USE = 'connection';
const LOCAL_MODEL = 'opencode-local.model';
const LOCAL_PATH = 'opencode-local.path';
const find = (id: ProviderId) => PROVIDERS.find((p) => p.id === id)!;

// The connections the window's connections tab shows, for the whole app: each its own service, and one of them the crew runs on
export class Connections {
  constructor(private chat: Chat) {}

  list() {
    const active = this.active();
    return PROVIDERS.map((p) => ({
      ...p,
      saved: 'key' in p ? !!this.chat.secrets.read(keyOf(p.id)) : false,
      active: p.id === active,
      model: p.id === 'opencode-local' ? this.localModel() : null,
      path: p.id === 'opencode-local' ? this.openCodePath() : null,
    }));
  }

  active(): ProviderId {
    const id = this.chat.store.readSetting(IN_USE);
    return PROVIDERS.find((p) => p.id === id)?.id ?? DEFAULT_PROVIDER;
  }

  engine(): AgentEngine {
    return this.active() === 'opencode-local' ? 'opencode' : 'claude';
  }

  // OpenCode is put in use only with a model, so it always has one
  model(engine: AgentEngine, claude: string) {
    if (engine === 'claude') return claude;
    const model = this.localModel();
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
    this.chat.emit('changed', { topic: 'connections' });
  }

  // A connection in use whose key goes falls back to the subscription rather than running on nothing
  removeKey(id: ProviderId) {
    this.chat.secrets.remove(keyOf(id));
    if (this.active() === id) this.chat.store.writeSetting(IN_USE, DEFAULT_PROVIDER);
    this.chat.emit('changed', { topic: 'connections' });
  }

  async checkOpenCode(model: string | null) {
    if (!model) return { ok: false, error: { code: 'connect.opencodeChoose' } } as const;
    return this.chat.localAgent.check(model);
  }

  // Asks one connection who it answers as, whether or not it is in use, so a wrong key shows before any work runs on it
  async check(id: ProviderId) {
    if (id === 'opencode-local') return this.checkOpenCode(this.localModel());
    if (!('key' in find(id))) return this.chat.agent.check(null);
    const key = this.chat.secrets.read(keyOf(id));
    return key ? this.chat.agent.check(key) : ({ ok: false, error: { code: 'account.noKey' } } as const);
  }
}
