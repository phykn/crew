import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import type { Image } from '../../../shared';
import type { Ask, OpenCodeApi, OpenCodeShape, Turn } from './api';
import { joined, OpenCodeFailure, openCodeFailure, openCodeModelRef, pluginName, sortModels } from './api';

const catalog = z.object({
  providers: z.array(
    z.object({
      id: z.string().min(1),
      models: z.record(
        z.string(),
        z.object({
          id: z.string().min(1),
          name: z.string(),
          status: z.string().optional(),
          capabilities: z.object({
            toolcall: z.boolean(),
            input: z.object({ text: z.boolean(), image: z.boolean() }),
          }),
        }),
      ),
    }),
  ),
});
const parts = z.array(
  z.looseObject({
    type: z.string(),
    text: z.string().optional(),
    synthetic: z.boolean().optional(),
  }),
);
const history = z.array(
  z.object({
    info: z.looseObject({
      id: z.string(),
      role: z.string(),
      time: z.looseObject({ completed: z.number().optional() }),
      error: z.unknown().optional(),
      tokens: z.object({ input: z.number(), output: z.number() }).optional(),
    }),
    parts,
  }),
);
const status = z.record(
  z.string(),
  z.object({
    type: z.string(),
    attempt: z.number().optional(),
    message: z.string().optional(),
  }),
);
const mcpStatus = z.record(z.string(), z.object({ status: z.string(), error: z.string().optional() }));
const asked = z.object({
  id: z.string(),
  sessionID: z.string(),
  permission: z.string(),
  patterns: z.array(z.string()),
  metadata: z.record(z.string(), z.unknown()).default({}),
  tool: z.object({ messageID: z.string(), callID: z.string() }).optional(),
});
const event = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('message.part.updated'),
    properties: z.object({
      part: z.looseObject({
        id: z.string(),
        sessionID: z.string(),
        type: z.string(),
      }),
    }),
  }),
  z.object({
    type: z.literal('message.part.delta'),
    properties: z.object({
      sessionID: z.string(),
      partID: z.string(),
      field: z.string(),
      delta: z.string(),
    }),
  }),
  z.object({
    type: z.literal('session.idle'),
    properties: z.object({ sessionID: z.string() }),
  }),
  z.object({ type: z.literal('permission.asked'), properties: asked }),
]);

const toAsk = (p: z.infer<typeof asked>): Ask => ({
  kind: 'ask',
  id: p.id,
  session: p.sessionID,
  action: p.permission,
  resources: p.patterns,
  metadata: p.metadata,
  call: p.tool && { message: p.tool.messageID, id: p.tool.callID },
});

export const textOf = (list: z.infer<typeof parts>) =>
  joined(list.filter((part) => part.type === 'text' && !part.synthetic).map((part) => part.text));

// OpenCode 1's own routes, each run against the project folder
export const v1: OpenCodeShape = {
  health: '/path',

  config(prompt, servers, run) {
    // The last matching rule wins; the denied tools would act past the crew (a member's skills are in its prompt),
    // and the shell is left to the gate plugin
    const permission = run
      ? {
          '*': 'ask',
          ...Object.fromEntries(
            ['question', 'plan_enter', 'plan_exit', 'task', 'execute', 'skill'].map((tool) => [tool, 'deny']),
          ),
          // An MCP resource is read past the server's own tools, which the member may not hold
          read: { '*': 'ask', 'mcp:*': 'deny' },
          bash: 'allow',
        }
      : { '*': 'deny' };
    return {
      agent: { crew: { mode: 'primary', prompt, permission } },
      // A refusal would otherwise end the whole turn, every other call waiting beside it included
      ...(run ? { experimental: { continue_loop_on_deny: true } } : {}),
      ...(run?.plugin ? { plugin: [pathToFileURL(run.plugin).href] } : {}),
      mcp: Object.fromEntries(
        Object.entries(servers).map(([name, server]) => [
          name,
          run?.guarded.includes(name)
            ? // OpenCode gives a tool a minute by default, and the app's own tools may wait hours on the user's card
              { ...server, enabled: true, oauth: false, timeout: 24 * 60 * 60 * 1000 }
            : { ...server, enabled: true },
        ]),
      ),
    };
  },

  plugin(url, token) {
    // Bun's fetch would give up on a call the user takes long to answer, so it waits without limit and asks again if cut
    return `const ask = async (body) => {
  for (;;) {
    try {
      const res = await fetch(${JSON.stringify(url)}, {
        method: 'POST',
        headers: { authorization: ${JSON.stringify(`Bearer ${token}`)}, 'content-type': 'application/json' },
        body: JSON.stringify(body),
        timeout: false,
      });
      if (res.ok) return await res.json();
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
};
export const CrewGate = async () => {
  await ask({ ready: true });
  return {
    'tool.execute.before': async (input, output) => {
      const { refused } = await ask({ tool: input.tool, call: input.callID, args: output.args ?? {} });
      if (refused) throw new Error(refused);
    },
    // A command could answer its own asks with the server's password, so the shell is not given it
    'shell.env': async (input, output) => {
      output.env.OPENCODE_SERVER_PASSWORD = '';
      output.env.OPENCODE_CONFIG = '';
    },
  };
};
`;
  },

  connect(request, directory): OpenCodeApi {
    const at = '?' + new URLSearchParams({ directory });
    const json = async (route: string, options?: { body?: object; signal?: AbortSignal }) =>
      (await request(route + (route.includes('?') ? '&' + at.slice(1) : at), options)).json();
    const session = (id: string) => `/session/${encodeURIComponent(id)}`;
    const read = async (id: string, limit: number, signal?: AbortSignal) =>
      history.parse(await json(`${session(id)}/message?limit=${limit}`, { signal }));
    return {
      events: '/event' + at,

      async models() {
        const { providers } = catalog.parse(await json('/config/providers'));
        return sortModels(
          providers.flatMap(({ id: provider, models }) =>
            Object.values(models)
              .filter(
                ({ status, capabilities }) =>
                  status !== 'deprecated' && capabilities.toolcall && capabilities.input.text,
              )
              .map(({ id, name, capabilities }) => ({
                id: `${provider}/${id}`,
                provider,
                name,
                vision: capabilities.input.image,
              })),
          ),
        );
      },

      async tools() {
        return z.array(z.string()).parse(await json('/experimental/tool/ids'));
      },

      async plugins() {
        const { plugin } = z.object({ plugin: z.array(z.unknown()).default([]) }).parse(await json('/config'));
        return plugin.map(pluginName);
      },

      // The first status read waits for the folder's MCP servers; one still not connected gets one explicit connect
      async connectTools(names, signal) {
        const first = mcpStatus.parse(await json('/mcp', { signal }));
        const pending = names.filter((name) => first[name]?.status !== 'connected');
        if (!pending.length) return Object.keys(first);
        for (const name of pending)
          await json(`/mcp/${encodeURIComponent(name)}/connect`, {
            body: {},
            signal,
          });
        const now = mcpStatus.parse(await json('/mcp', { signal }));
        const missing = pending.find((name) => now[name]?.status !== 'connected');
        if (missing) {
          const why = now[missing]?.error ?? now[missing]?.status ?? 'not configured';
          throw new Error(`OpenCode could not connect to ${missing}: ${why}`);
        }
        return Object.keys(now);
      },

      async openSession(_model, resume, fork) {
        const route = resume ? session(resume) + (fork ? '/fork' : '') : '/session';
        const body = !resume || fork ? {} : undefined;
        return z.object({ id: z.string() }).parse(await json(route, { body })).id;
      },

      async lastMessage(id) {
        return (await read(id, 1)).at(-1)?.info.id ?? '';
      },

      async prompt(id, model, text, images: Image[]) {
        const ref = openCodeModelRef(model);
        await request(`${session(id)}/prompt_async${at}`, {
          body: {
            agent: 'crew',
            model: { providerID: ref.provider, modelID: ref.model },
            parts: [
              { type: 'text', text },
              ...images.map((image, n) => ({
                type: 'file',
                mime: image.mediaType,
                filename: `image-${n + 1}`,
                url: `data:${image.mediaType};base64,${image.data}`,
              })),
            ],
          },
        });
      },

      async turn(id, before, signal): Promise<Turn | undefined> {
        const current = status.parse(await json('/session/status', { signal }))[id];
        // OpenCode retries a failing provider without end; a run that fails is retried by the crew after a wait
        if (current?.type === 'retry' && (current.attempt ?? 0) >= 5) {
          const given = openCodeFailure(current.message ?? 'retrying');
          throw new OpenCodeFailure(`OpenCode gave up on the model: ${current.message ?? 'retrying'}`, given.why);
        }
        if (current && current.type !== 'idle') return undefined;
        // Message ids rise with time, so the turn's replies are the assistant ones after the last message before it, and
        // a long turn is read further back until that message is reached
        let messages = await read(id, 50, signal);
        for (let limit = 200; messages.length >= limit / 4 && messages[0].info.id > before; limit *= 4)
          messages = await read(id, limit, signal);
        const replies = messages.filter(({ info }) => info.role === 'assistant' && info.id > before);
        const last = replies.at(-1);
        const tokens = { input: 0, output: 0 };
        for (const { info } of replies) {
          tokens.input += info.tokens?.input ?? 0;
          tokens.output += info.tokens?.output ?? 0;
        }
        return {
          done: !!last?.info.time.completed,
          text: joined(replies.map((reply) => textOf(reply.parts))),
          error: last?.info.error ? openCodeFailure(last.info.error) : undefined,
          tokens,
        };
      },

      // A part counts once it is seen to be text, since reasoning streams the same way
      reader() {
        const text = new Set<string>();
        return (data) => {
          const parsed = event.safeParse(data);
          if (!parsed.success) return undefined;
          const { data: e } = parsed;
          if (e.type === 'session.idle') return { kind: 'idle', session: e.properties.sessionID };
          if (e.type === 'permission.asked') return toAsk(e.properties);
          if (e.type === 'message.part.updated') {
            if (e.properties.part.type === 'text') text.add(e.properties.part.id);
            return undefined;
          }
          if (e.properties.field !== 'text' || !text.has(e.properties.partID)) return undefined;
          return {
            kind: 'text',
            session: e.properties.sessionID,
            block: e.properties.partID,
            delta: e.properties.delta,
          };
        };
      },

      async pending() {
        return z
          .array(asked)
          .parse(await json('/permission'))
          .map(toAsk);
      },

      // A refusal without words stops the whole turn, so a refusal always says why
      async answer(ask, allow, message) {
        const body = allow ? { reply: 'once' } : { reply: 'reject', message: message || 'Refused by the crew guard.' };
        await json(`/permission/${encodeURIComponent(ask.id)}/reply`, { body });
      },

      // An MCP tool's request carries no input, which its call in the message holds
      async input(ask) {
        if (!ask.call) return ask.metadata;
        const message = z
          .object({
            parts: z.array(
              z.looseObject({
                callID: z.string().optional(),
                state: z.looseObject({}).optional(),
              }),
            ),
          })
          .parse(await json(`${session(ask.session)}/message/${encodeURIComponent(ask.call.message)}`));
        const part = message.parts.find((p) => p.callID === ask.call!.id);
        const input = (part?.state as { input?: unknown } | undefined)?.input;
        return input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
      },

      async abort(id) {
        await json(`${session(id)}/abort`, {
          body: {},
          signal: AbortSignal.timeout(1000),
        });
      },

      async remove(id) {
        await request(session(id) + at, { method: 'DELETE' });
      },

      async probe(model) {
        const id = z.object({ id: z.string() }).parse(await json('/session', { body: {} })).id;
        try {
          return await pong(id, model);
        } finally {
          await this.remove(id).catch(() => undefined);
        }
      },
    };

    async function pong(id: string, model: string) {
      const ref = openCodeModelRef(model);
      const reply = z
        .object({
          info: z.object({
            error: z
              .object({
                data: z.looseObject({ statusCode: z.number().optional() }),
              })
              .optional(),
          }),
          parts,
        })
        .parse(
          await json(`${session(id)}/message`, {
            body: {
              agent: 'crew',
              model: { providerID: ref.provider, modelID: ref.model },
              parts: [{ type: 'text', text: 'Reply with just the word PONG.' }],
            },
          }),
        );
      if (reply.info.error?.data.statusCode === 429) return 'rate';
      return reply.info.error || !textOf(reply.parts).trim() ? 'failed' : 'ok';
    }
  },
};
