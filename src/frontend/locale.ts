import { type Mode, type Say, MODES, MenuWords, TABS, baseKey } from '../shared';
import type { Act } from '../backend/domain/activity';
import type { CampWork } from '../backend/adapters/electron/camp';
import { KO, type Key } from './ko';
import { EN } from './en';
import { KIT } from './crew';
import { lang, t, tOr } from './lang';
import { until } from './time';

const ROLES = [
  'interpreter',
  'conductor',
  'researcher',
  'coder',
  'writer',
  'reviewer',
  'proofreader',
  'tester',
  'images',
  'librarian',
];
// Each workflow's steps
const FLOWS: Record<string, string[]> = {
  code: ['plan', 'plan_review', 'develop', 'review', 'test'],
  doc: ['write', 'review'],
  improve: ['structure'],
  research: ['research'],
};

type Dict = Record<Key, string>;
const pick = (dict: Dict, key: string) => dict[key as Key];
const byRole = (dict: Dict, kind: string) => Object.fromEntries(ROLES.map((r) => [r, pick(dict, `${kind}.${r}`)]));

// The names the window hands the main process, so 리드 and the record use the ones the screen shows
function namesIn(dict: Dict) {
  return {
    roles: byRole(dict, 'role'),
    nicknames: byRole(dict, 'nick'),
    workflows: Object.fromEntries(
      Object.entries(FLOWS).map(([flow, steps]) => [
        flow,
        {
          label: pick(dict, `flow.${flow}`),
          steps: Object.fromEntries(steps.map((s) => [s, pick(dict, `flow.${flow}.${s}`)])),
        },
      ]),
    ),
    modes: Object.fromEntries(MODES.map((m) => [m, pick(dict, `mode.${m}`)])),
  };
}
// The Korean names, which tests and scripts name members by
export const NAMES = namesIn(KO);
export const names = () => (lang() === 'en' ? namesIn(EN) : NAMES);

// The words of the app's menu; a tab goes by the name it has on screen
export const menuWords = () =>
  Object.fromEntries(
    MenuWords.keyType.options.map((k) => [
      k,
      (TABS as readonly string[]).includes(k) ? tOr(`tab.${k}`) : tOr(`menu.${k}`),
    ]),
  ) as MenuWords;

export const roleName = (key: unknown) => tOr(`role.${baseKey(String(key))}`);
// A model as the window names it everywhere: Sonnet, not sonnet
export const modelLabel = (m: string) => {
  const local = /(?:^|\/)models--[^/]+--([^/]+)\/snapshots\//.exec(m)?.[1];
  // OpenCode's ids start with the provider, which would leave a member's line no room for the model
  return local ?? (/^[^/]+\//.test(m) ? m.slice(m.indexOf('/') + 1) : m.charAt(0).toUpperCase() + m.slice(1));
};
export const modeLabels = () => Object.fromEntries(MODES.map((m) => [m, t(`mode.${m}`)])) as Record<Mode, string>;
// An answer card's buttons; a pick-one card's options are task names and show as they are
export const answerLabel = (o: string) => (`answer.${o}` in KO ? t(`answer.${o}` as Key) : o);
export const providerName = (id: string) => ({
  label: tOr(`provider.${id}`),
  means: tOr(`provider.${id}.means`),
});

// What plays over a member's head in the camp
export const campScene = (scene: string) => tOr(`scene.${scene}`);
export const doing = (work: CampWork) =>
  'step' in work ? t('camp.doing', { step: work.step }) : t(`camp.run.${work.run}`);

// The end of a long path, since the file's own name tells it apart
const tail = (file: string) => (file.length > 32 ? `…/${file.split('/').slice(-2).join('/')}` : file);

// What a member is doing this moment; a command is never shown, since it can hold a secret, and an address only by its site
export function acting({ kind, what }: Act, whole = false) {
  switch (kind) {
    case 'read':
    case 'write':
    case 'edit':
      return t(`act.${kind}`, { what: whole ? what : tail(what) });
    case 'search':
      return what ? t('act.search', { what }) : t('act.files');
    case 'web':
      return URL.canParse(what) ? t('act.page', { what: new URL(what).host }) : t('act.web', { what });
    case 'wiki':
      return what ? t('act.wikiPage', { what }) : t('act.wiki');
    case 'ask':
      return t('act.ask', { what: roleName(what) });
    case 'tool': {
      const [server, own] = what.split(' ');
      if (!['app', 'crew'].includes(server)) return t('act.tool', { what: server });
      return `act.${own}` in KO ? t(`act.${own}` as Key) : t('act.app');
    }
    default:
      return t(`act.${kind}`, { what });
  }
}

// A guard line's reason is a code when the user was asked, and the guard's own words when it refused outright
const reason = (r: unknown) => (typeof r === 'object' && r ? say(r as Say) : String(r));

// Each record line and reason, worded from its code; an unknown code shows as itself
export function say(s: Say): string {
  const a = s as unknown as Record<string, never>;
  const v = { ...(a as Record<string, string | number>) };
  // A starting nickname was recorded in the language of its day; one the user never changed follows the window's language
  const nick = `nick.${baseKey(String(a.role))}`;
  if (a.nickname && nick in KO && [KO[nick as Key], EN[nick as Key]].includes(a.nickname)) v.nickname = t(nick as Key);
  const step = String(a.step ?? '');
  const role = roleName(a.role);
  const line = (key: Key, more: Record<string, string | number> = {}) => t(key, { ...v, role, step, ...more });
  // A line in place of a task's report says which task it was about
  if (a.about) return line('say.chat.about', { why: say({ ...s, about: null }) });
  switch (s.code) {
    case 'task.unsaid':
    case 'task.replan':
    case 'task.blocked':
    case 'task.fail':
      return line(`say.${s.code}`, { why: say(a.why) });
    case 'step.incomplete':
      return line('say.step.incomplete', { missing: (a.missing as string[]).join(', ') });
    case 'step.done':
      return line('say.step.done', {
        state: t(a.verdict === 'rework' ? 'say.step.rework' : 'say.step.ok'),
        more: a.summary === step ? '' : ` — ${a.summary}`,
      });
    case 'guard.denied':
    case 'guard.auto':
    case 'guard.approved':
    case 'guard.refused':
      return line(`say.${s.code}`, { reason: reason(a.reason) });
    case 'card.approval': {
      // A tool the user would know by what it does is asked about as that act, with the tool's name only after
      const r = a.reason as { code?: string; tool?: string } | null;
      const what = (a.what ? `\n${a.what}` : '') + (a.left ? t('say.card.left', { n: a.left }) : '');
      const act = r?.code === 'reason.tool' ? `say.act.${r.tool}` : '';
      return act in KO
        ? line('say.card.act', { act: t(act as Key), tool: String(r!.tool), what })
        : line('say.card.approval', { reason: reason(a.reason), what });
    }
    case 'confirm.deleteSession':
      return line('say.confirm.deleteSession', { session: `#${a.session}` });
    case 'confirm.hire':
      return line(a.hired ? 'say.confirm.rehire' : 'say.confirm.fire');
    case 'confirm.mode':
      return line('say.confirm.mode', { mode: modeLabels()[a.mode as Mode] ?? String(a.mode) });
    case 'retries':
      return a.error ? line('say.retriesWhy', { error: reason(a.error) }) : line('say.retries');
    case 'missing':
      return line('say.missing', { missing: (a.missing as string[]).join(', ') });
    case 'chat.limit':
    case 'task.limit':
      return a.until ? line(`say.${s.code}Until`, { until: until(a.until) }) : line(`say.${s.code}`);
    case 'chat.noLogin':
    case 'chat.badKey':
    case 'account.noLogin':
    case 'account.badKey':
      return line(s.engine === 'opencode' ? 'say.chat.openCodeAuth' : `say.${s.code}`);
    case 'chat.restarted': {
      const titles = (a.titles as string[]).join(', ');
      if (!titles) return line('say.chat.cut');
      return line('say.chat.restarted', { titles }) + (a.answer ? ` ${line('say.chat.cutToo')}` : '');
    }
    case 'chat.error':
      return line('say.chat.error', { error: a.error ?? t('say.unknownError') });
    case 'perm.change': {
      const scope = (s: string) => t(s === 'none' ? 'perm.none' : (`scope.${s}` as Key));
      const parts = (a.parts as { what: string; sign: string; name: string }[]).map((p) => {
        const [server, access] = p.name.split(':');
        // Named as the switches are; the user's own go by their names
        const own = KIT[server] ? t(KIT[server].label) : server;
        const name =
          p.what === 'mcp'
            ? `${own}(${tOr(`say.access.${access}`)})`
            : p.what === 'tool' && `tool.${server}` in KO
              ? t(`tool.${server}` as Key)
              : own;
        return t('say.perm.part', { part: tOr(`say.part.${p.what}`), sign: p.sign, name });
      });
      const write = a.write as [string, string] | null;
      if (write) parts.push(t('say.perm.write', { from: scope(write[0]), to: scope(write[1]) }));
      return parts.join(', ') || t('say.perm.none');
    }
    case 'wf.noRole':
      return line('say.wf.noRole', { role: roleName(a.role) });
    case 'wf.schema':
    case 'account.other':
      return String(a.text);
    case 'request':
      return line('say.request', { from: roleName(a.from), to: roleName(a.to) });
    case 'write.wait':
      return line('say.write.wait', { tasks: `#${(a.tasks as number[]).join(', #')}` });
    case 'task.reverted':
    case 'task.remade': {
      const kept = a.kept as string[];
      return line(`say.${s.code}`, {
        restored: (a.restored as string[]).join(', ') || '-',
        kept: kept.length ? t('say.task.revertKept', { files: kept.join(', ') }) : '',
      });
    }
    case 'confirm.revert':
    case 'confirm.remake':
      return line(`say.${s.code}`, { files: (a.files as string[]).join(', ') });
    case 'revert.busy':
      return line('say.revert.busy', { tasks: `#${(a.tasks as number[]).join(', #')}` });
    case 'write.stale':
      return line('say.write.stale', { files: (a.files as string[]).join(', ') });
    default:
      if (s.code.startsWith('connect.') && s.code in KO) return line(s.code as Key);
      return `say.${s.code}` in KO ? line(`say.${s.code}` as Key) : s.code;
  }
}
