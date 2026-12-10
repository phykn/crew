import { z } from 'zod';
import type { Ask, OpenCodeApi, Turn } from './api';
import { openCodeModelRef, pluginName, sortModels } from './api';
import type { OpenCodeHost } from './host';

const list = <T extends z.ZodType>(item: T) => z.object({ data: z.array(item) });
const model = z.looseObject({
  id: z.string(),
  providerID: z.string(),
  name: z.string(),
  enabled: z.boolean().optional(),
  status: z.string().optional(),
  capabilities: z.object({ tools: z.boolean(), input: z.array(z.string()) }),
});
const content = z.array(z.looseObject({ type: z.string(), text: z.string().optional() }));
const message = z.looseObject({
  id: z.string(),
  time: z.looseObject({ completed: z.number().optional() }),
  content: content.default([]),
  finish: z.string().optional(),
  error: z.unknown().optional(),
  tokens: z.object({ input: z.number(), output: z.number() }).optional(),
});
const asked = z.object({
  id: z.string(),
  sessionID: z.string(),
  action: z.string(),
  resources: z.array(z.string()).default([]),
  metadata: z.record(z.string(), z.unknown()).default({}),
  source: z
    .looseObject({
      messageID: z.string().optional(),
      callID: z.string().optional(),
    })
    .optional(),
});
const event = z.looseObject({ type: z.string(), data: z.unknown() });

const toAsk = (p: z.infer<typeof asked>): Ask => ({
  kind: 'ask',
  id: p.id,
  session: p.sessionID,
  action: p.action,
  resources: p.resources,
  metadata: p.metadata,
  call: p.source?.messageID && p.source.callID ? { message: p.source.messageID, id: p.source.callID } : undefined,
});
const textOf = (parts: z.infer<typeof content>) =>
  parts
    .filter((part) => part.type === 'text')
    .map((part) => part.text ?? '')
    .join('');

// OpenCode 2's /api routes, which need the folder named on each call and the server's password
export function v2(request: OpenCodeHost['request'], directory: string): OpenCodeApi {
  const at = 'location[directory]=' + encodeURIComponent(directory);
  const json = async (route: string, options?: { body?: object; signal?: AbortSignal }) => {
    const res = await request(route + (route.includes('?') ? '&' : '?') + at, options);
    return res.status === 204 ? undefined : res.json();
  };
  const session = (id: string) => `/api/session/${encodeURIComponent(id)}`;
  const last = async (id: string, signal?: AbortSignal) =>
    list(message).parse(await json(`${session(id)}/message?type=assistant&limit=1`, { signal })).data[0];
  return {
    health: '/api/session/active',
    events: '/api/event',

    config(prompt, servers, guarded) {
      // The last matching rule wins, so the run's own servers, which guard their own calls, come after the ask
      const permissions = [
        { action: '*', resource: '*', effect: 'ask' },
        ...guarded.map((name) => ({
          action: `${name.replace(/[^a-zA-Z0-9_-]/g, '_')}_*`,
          resource: '*',
          effect: 'allow',
        })),
      ];
      return {
        agents: { crew: { mode: 'primary', system: prompt, permissions } },
        mcp: {
          servers: Object.fromEntries(
            // A code-mode server hands the model a script runner, whose calls the guard would not see one by one
            Object.entries(servers).map(([name, server]) => [
              name,
              server.type === 'remote' ? { ...server, oauth: false, codemode: false } : { ...server, codemode: false },
            ]),
          ),
        },
      };
    },

    async models() {
      const { data } = list(model).parse(await json('/api/model'));
      return sortModels(
        data
          .filter(
            (m) =>
              m.enabled !== false &&
              m.status !== 'deprecated' &&
              m.capabilities.tools &&
              m.capabilities.input.includes('text'),
          )
          .map((m) => ({
            id: `${m.providerID}/${m.id}`,
            provider: m.providerID,
            name: m.name,
            vision: m.capabilities.input.includes('image'),
          })),
      );
    },

    async plugins() {
      const sources = z.array(
        z.looseObject({ info: z.looseObject({ plugins: z.array(z.unknown()).optional() }).optional() }),
      );
      return sources.parse(await json('/api/config')).flatMap((source) => (source.info?.plugins ?? []).map(pluginName));
    },

    async connectTools(names, signal) {
      const status = list(
        z.looseObject({
          name: z.string(),
          status: z.looseObject({ status: z.string() }),
        }),
      );
      for (;;) {
        const { data } = status.parse(await json('/api/mcp', { signal }));
        const now = new Map(data.map((server) => [server.name, server.status as { status: string; error?: string }]));
        const failed = names.find((name) => now.get(name)?.status === 'failed');
        if (failed) throw new Error(`OpenCode could not connect to ${failed}: ${now.get(failed)?.error ?? 'failed'}`);
        if (names.every((name) => now.get(name)?.status === 'connected')) return [...now.keys()];
        await new Promise((resolve) => setTimeout(resolve, 500));
        signal.throwIfAborted();
      }
    },

    async openSession(chosen, resume, fork) {
      const id = z.object({ data: z.object({ id: z.string() }) });
      if (resume && fork) return id.parse(await json(`${session(resume)}/fork`, { body: {} })).data.id;
      if (resume) return id.parse(await json(session(resume))).data.id;
      const ref = openCodeModelRef(chosen);
      return id.parse(
        await json('/api/session', {
          body: {
            location: { directory },
            agent: 'crew',
            model: { providerID: ref.provider, id: ref.model },
          },
        }),
      ).data.id;
    },

    async lastMessage(id) {
      return (await last(id))?.id ?? '';
    },

    async prompt(id, _model, text, images) {
      await json(`${session(id)}/prompt`, {
        body: {
          text,
          files: images.map((image) => ({
            uri: `data:${image.mediaType};base64,${image.data}`,
          })),
        },
      });
    },

    async turn(id, before, signal): Promise<Turn | undefined> {
      const active = z
        .object({ data: z.record(z.string(), z.unknown()) })
        .parse(await json('/api/session/active', { signal }));
      if (id in active.data) return undefined;
      const reply = await last(id, signal);
      const fresh = reply && reply.id > before ? reply : undefined;
      return {
        done: !!fresh?.time.completed,
        text: fresh ? textOf(fresh.content) : '',
        error: fresh?.error ? JSON.stringify(fresh.error).slice(0, 500) : undefined,
        tokens: {
          input: fresh?.tokens?.input ?? 0,
          output: fresh?.tokens?.output ?? 0,
        },
      };
    },

    reader() {
      return (data) => {
        const parsed = event.safeParse(data);
        if (!parsed.success) return undefined;
        const { type } = parsed.data;
        const body = parsed.data.data as { sessionID?: string; delta?: string };
        if (type === 'permission.asked') {
          const ask = asked.safeParse(body);
          return ask.success ? toAsk(ask.data) : undefined;
        }
        if (!body?.sessionID) return undefined;
        if (type === 'session.text.delta' && typeof body.delta === 'string')
          return { kind: 'text', session: body.sessionID, delta: body.delta };
        if (type === 'session.execution.succeeded' || type === 'session.execution.failed')
          return { kind: 'idle', session: body.sessionID };
        return undefined;
      };
    },

    async pending() {
      return list(asked)
        .parse(await json('/api/permission/request'))
        .data.map(toAsk);
    },

    async answer(ask, allow, message) {
      const body = allow
        ? { decision: 'once' }
        : {
            decision: 'reject',
            message: message || 'Refused by the crew guard.',
          };
      await json(`${session(ask.session)}/permission/${encodeURIComponent(ask.id)}/reply`, { body });
    },

    async input(ask) {
      const input = ask.metadata.input;
      return input && typeof input === 'object' ? (input as Record<string, unknown>) : ask.metadata;
    },

    async abort(id) {
      await json(`${session(id)}/interrupt`, {
        body: {},
        signal: AbortSignal.timeout(1000),
      });
    },

    async probe(chosen) {
      const id = await this.openSession(chosen);
      const before = await this.lastMessage(id);
      await this.prompt(id, chosen, 'Reply with just the word PONG.', []);
      const signal = AbortSignal.timeout(170_000);
      for (let idle = 0; idle < 20; ) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        signal.throwIfAborted();
        const turn = await this.turn(id, before, signal);
        if (!turn) continue;
        if (!turn.done) {
          idle++;
          continue;
        }
        if (turn.error?.includes('429')) return 'rate';
        return turn.error || !turn.text.trim() ? 'failed' : 'ok';
      }
      return 'failed';
    },
  };
}
