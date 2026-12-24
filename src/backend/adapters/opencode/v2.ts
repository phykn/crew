import { z } from 'zod';
import type { Ask, OpenCodeApi, OpenCodeShape, Turn } from './api';
import { joined, openCodeFailure, openCodeModelRef, toolPrefix, pluginName, sortModels } from './api';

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
      id: z.string().optional(),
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
  call: p.source?.messageID && p.source.id ? { message: p.source.messageID, id: p.source.id } : undefined,
});
const textOf = (parts: z.infer<typeof content>) =>
  joined(parts.filter((part) => part.type === 'text').map((part) => part.text));

// OpenCode 2's own tools that ask before they run (write and its worktree removal ask as edit); its shell is left out
// for crew's own, since it runs a command it reads as only changing folder unasked, and a member's skills are in its prompt
const ASKING = ['read', 'glob', 'grep', 'edit', 'webfetch', 'websearch'];

// OpenCode 2's /api routes, which need the folder named on each call and the server's password
export const v2: OpenCodeShape = {
  health: '/api/session/active',

  config(prompt, servers, run) {
    // A tool OpenCode 2 adds may never ask, so only the tools known to ask are offered, and each session adds its
    // servers' tools; a denied tool is not offered at all
    const permissions = [
      { action: '*', resource: '*', effect: 'deny' },
      ...(run ? ASKING.map((action) => ({ action, resource: '*', effect: 'ask' })) : []),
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

  connect(request, directory): OpenCodeApi {
    const at = 'location[directory]=' + encodeURIComponent(directory);
    const json = async (route: string, options?: { body?: object; signal?: AbortSignal; method?: 'PATCH' }) => {
      const res = await request(route + (route.includes('?') ? '&' : '?') + at, options);
      return res.status === 204 ? undefined : res.json();
    };
    const session = (id: string) => `/api/session/${encodeURIComponent(id)}`;
    const last = async (id: string, signal?: AbortSignal) =>
      list(message).parse(await json(`${session(id)}/message?type=assistant&limit=1`, { signal })).data[0];
    return {
      events: '/api/event',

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
        return sources
          .parse(await json('/api/config'))
          .flatMap((source) => (source.info?.plugins ?? []).map(pluginName));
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

      async openSession(chosen, resume, fork, servers = []) {
        const id = z.object({ data: z.object({ id: z.string() }) });
        const permissions = servers.map((server) => ({
          action: toolPrefix(server) + '*',
          resource: '*',
          effect: 'ask',
        }));
        if (!resume) {
          const ref = openCodeModelRef(chosen);
          const body = { location: { directory }, agent: 'crew', model: { providerID: ref.provider, id: ref.model } };
          return id.parse(await json('/api/session', { body: { ...body, permissions } })).data.id;
        }
        const opened = fork
          ? id.parse(await json(`${session(resume)}/fork`, { body: {} })).data.id
          : id.parse(await json(session(resume))).data.id;
        // The servers may have changed since the session was made
        await json(session(opened), { body: { permissions }, method: 'PATCH' });
        return opened;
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
        // Newest first, so the turn's replies are the ones after the last message before it, and a long turn is read
        // further back until that message is reached
        const page = async (limit: number) =>
          list(message).parse(await json(`${session(id)}/message?type=assistant&limit=${limit}`, { signal })).data;
        let messages = await page(50);
        for (let limit = 200; messages.length >= limit / 4 && messages.at(-1)!.id > before; limit *= 4)
          messages = await page(limit);
        const replies = messages.filter((reply) => reply.id > before);
        const fresh = replies[0];
        const tokens = { input: 0, output: 0 };
        for (const reply of replies) {
          tokens.input += reply.tokens?.input ?? 0;
          tokens.output += reply.tokens?.output ?? 0;
        }
        return {
          done: !!fresh?.time.completed,
          text: joined(replies.map((reply) => textOf(reply.content)).reverse()),
          error: fresh?.error ? openCodeFailure(fresh.error) : undefined,
          tokens,
        };
      },

      // A piece of text does not say which stretch it is of, so what happens in between parts them
      reader() {
        let block = 0;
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
            return { kind: 'text', session: body.sessionID, block: String(block), delta: body.delta };
          if (/^session\.(text\.(started|ended)|reasoning|step|tool)/.test(type)) block++;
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

      // An ask names only what the call reaches, such as an edit's files; the call holds what it does
      async input(ask) {
        if (!ask.call) return {};
        const call = z.object({
          data: z.object({
            content: z.array(
              z.looseObject({ type: z.string(), id: z.string().optional(), state: z.looseObject({}).optional() }),
            ),
          }),
        });
        const { content } = call.parse(
          await json(`${session(ask.session)}/message/${encodeURIComponent(ask.call.message)}`),
        ).data;
        const input = (
          content.find((part) => part.type === 'tool' && part.id === ask.call!.id)?.state as { input?: unknown }
        )?.input;
        return input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
      },

      // An "always" the user gave in their own OpenCode is kept for the project and outranks the crew agent's asks
      async saved() {
        const rows = list(z.looseObject({ action: z.string(), resource: z.string() })).parse(
          await json('/api/permission/saved'),
        );
        return rows.data.map(({ action, resource }) => `${action} ${resource}`);
      },

      async abort(id) {
        await json(`${session(id)}/interrupt`, {
          body: {},
          signal: AbortSignal.timeout(1000),
        });
      },

      async remove(id) {
        await request(`${session(id)}?${at}`, { method: 'DELETE' });
      },

      async probe(chosen) {
        const id = await this.openSession(chosen);
        try {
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
            if (turn.error?.status === 429) return 'rate';
            return turn.error || !turn.text.trim() ? 'failed' : 'ok';
          }
          return 'failed';
        } finally {
          await this.remove(id).catch(() => undefined);
        }
      },
    };
  },
};
