import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import type { Express } from 'express';
import { createApiApp, type ApiOptions, type CerebrasClientLike } from './api.js';
import { protectSdkDebugLogging } from './security.js';

type CallRecord = { key: string; model: string; role: string; user: string; maxTokens: number };
type FakeState = {
  calls: CallRecord[];
  keys: string[];
  active: number;
  maxActive: number;
  aborted: number;
  failRole?: string;
  slow?: boolean;
};

function fakeClient(key: string, state: FakeState): CerebrasClientLike {
  return {
    models: {
      list: async () => {
        if (key.startsWith('invalid')) throw Object.assign(new Error('unauthorized'), { status: 401 });
        return {
          object: 'list',
          data: [
            { id: 'gpt-oss-120b', owned_by: 'Cerebras' },
            { id: 'qwen-3.8-27b', owned_by: 'Cerebras' },
          ],
        };
      },
    },
    chat: {
      completions: {
        create: async (params) => {
          const messages = params.messages as Array<{ role: string; content: string }>;
          const system = messages[0]?.content ?? '';
          const user = messages[1]?.content ?? '';
          const roleName = /You are the (\w+)/.exec(system)?.[1] ?? 'Unknown';
          const role = roleName.toLowerCase();
          const model = String(params.model);
          state.calls.push({ key, model, role, user, maxTokens: Number(params.max_completion_tokens) });
          if (state.failRole === roleName) throw Object.assign(new Error('rate limited'), { status: 429 });

          let aborted = false;
          const stream = (async function* () {
            state.active += 1;
            state.maxActive = Math.max(state.maxActive, state.active);
            try {
              await new Promise((resolve) => setTimeout(resolve, state.slow ? 250 : 6));
              if (aborted) return;
              yield { choices: [{ delta: { content: `${roleName} output with a useful finding.` } }] };
              yield {
                choices: [],
                usage: { prompt_tokens: 21, completion_tokens: 9 },
                time_info: { completion_time: 0.03 },
              };
            } finally {
              state.active -= 1;
            }
          })();
          Object.assign(stream, {
            controller: {
              abort: () => {
                aborted = true;
                state.aborted += 1;
              },
            },
          });
          return stream as unknown as Awaited<
            ReturnType<CerebrasClientLike['chat']['completions']['create']>
          >;
        },
      },
    },
  };
}

function setup(options: { environmentKey?: string; failRole?: string } = {}) {
  const state: FakeState = {
    calls: [],
    keys: [],
    active: 0,
    maxActive: 0,
    aborted: 0,
    failRole: options.failRole,
  };
  const apiOptions: ApiOptions = {
    getEnvironmentKey: () => options.environmentKey,
    defaultModel: 'gpt-oss-120b',
    requestTimeoutMs: 2_000,
    createClient: (key) => {
      state.keys.push(key);
      return fakeClient(key, state);
    },
  };
  return { app: createApiApp(apiOptions), state };
}

async function listen(app: Express) {
  const server = app.listen(0);
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server did not bind to a TCP port.');
  return {
    server,
    url: `http://127.0.0.1:${address.port}`,
    close: async () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

async function post(url: string, path: string, body: unknown, headers: Record<string, string> = {}) {
  return fetch(`${url}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

async function configureSession(url: string, key: string) {
  const response = await post(url, '/api/config/test', {}, { 'X-Cerebras-API-Key': key });
  if (!response.ok) throw new Error('Could not configure test session.');
  const cookie = response.headers.get('set-cookie')?.split(';')[0];
  if (!cookie) throw new Error('The API did not set a test session cookie.');
  return cookie;
}

function parseEvents(raw: string) {
  return raw.split(/\r?\n\r?\n/).flatMap((packet) => {
    const data = packet.split(/\r?\n/).find((line) => line.startsWith('data:'));
    return data ? [JSON.parse(data.slice(5).trim()) as Record<string, unknown>] : [];
  });
}

test('missing and malformed credentials are rejected without returning a key', async () => {
  const { app } = setup();
  const server = await listen(app);
  try {
    const missing = await post(server.url, '/api/run', { prompt: 'Plan a workshop' });
    assert.equal(missing.status, 503);
    assert.equal(((await missing.json()) as { code: string }).code, 'missing_key');

    const invalid = await post(
      server.url,
      '/api/config/test',
      {},
      { 'X-Cerebras-API-Key': 'invalid-session-secret' },
    );
    assert.equal(invalid.status, 401);
    const payload = await invalid.text();
    assert.match(payload, /rejected this API key/i);
    assert.doesNotMatch(payload, /invalid-session-secret/);

    const sessionCookie = await configureSession(server.url, 'valid-session-key');

    const empty = await post(server.url, '/api/run', { prompt: '  ' }, { Cookie: sessionCookie });
    assert.equal(empty.status, 400);
    const tooLong = await post(
      server.url,
      '/api/run',
      { prompt: 'a'.repeat(8_001) },
      { Cookie: sessionCookie },
    );
    assert.equal(tooLong.status, 413);

    const badBudget = await post(
      server.url,
      '/api/run',
      { prompt: 'Plan a workshop', maxOutputTokens: 32 },
      { Cookie: sessionCookie },
    );
    assert.equal(badBudget.status, 400);
    const badConcurrency = await post(
      server.url,
      '/api/run',
      { prompt: 'Plan a workshop', concurrency: 5 },
      { Cookie: sessionCookie },
    );
    assert.equal(badConcurrency.status, 400);

    const malformed = await fetch(`${server.url}/api/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{not json',
    });
    assert.equal(malformed.status, 400);
  } finally {
    await server.close();
  }
});

test('SDK debug request logging cannot be enabled with credential-bearing headers', () => {
  const environment = { DEBUG: 'true' };
  protectSdkDebugLogging(environment);
  assert.equal(environment.DEBUG, 'false');
});

test('connection test supports request-scoped keys and returns only available model IDs', async () => {
  const { app, state } = setup();
  const server = await listen(app);
  try {
    const response = await post(
      server.url,
      '/api/config/test',
      {},
      { 'X-Cerebras-API-Key': 'session-key-one' },
    );
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const payload = (await response.json()) as { source: string; models: Array<{ id: string }> };
    assert.equal(payload.source, 'session');
    assert.deepEqual(
      payload.models.map((model) => model.id),
      ['gpt-oss-120b', 'qwen-3.8-27b'],
    );
    assert.doesNotMatch(JSON.stringify(payload), /session-key-one/);
    const setCookie = response.headers.get('set-cookie');
    assert.ok(setCookie?.includes('HttpOnly'));
    assert.ok(setCookie?.includes('SameSite=Strict'));
    if (process.env.NODE_ENV === 'production') assert.match(setCookie ?? '', /; Secure\b/);
    assert.doesNotMatch(setCookie ?? '', /session-key-one/);
    const sessionCookie = setCookie?.split(';')[0];
    assert.ok(sessionCookie);

    const configWithSession = (await fetch(`${server.url}/api/config`, {
      headers: { Cookie: sessionCookie },
    }).then((result) => result.json())) as { sessionCredentialConfigured: boolean };
    assert.equal(configWithSession.sessionCredentialConfigured, true);

    await post(
      server.url,
      '/api/config/test',
      {},
      {
        'X-Cerebras-API-Key': 'session-key-two',
        Cookie: sessionCookie,
      },
    );
    assert.deepEqual(state.keys, ['session-key-one', 'session-key-two']);

    const run = await post(
      server.url,
      '/api/run',
      {
        prompt: 'Plan a meetup',
        concurrency: 2,
        maxOutputTokens: 512,
      },
      { Cookie: sessionCookie },
    );
    assert.equal(run.status, 200);
    await run.text();
    assert.equal(state.keys.at(-1), 'session-key-two');

    const removed = await post(server.url, '/api/config/remove', {}, { Cookie: sessionCookie });
    assert.equal(removed.status, 200);
    assert.match(removed.headers.get('set-cookie') ?? '', /Max-Age=0/);
    const configAfterRemoval = (await fetch(`${server.url}/api/config`, {
      headers: { Cookie: sessionCookie },
    }).then((result) => result.json())) as { sessionCredentialConfigured: boolean };
    assert.equal(configAfterRemoval.sessionCredentialConfigured, false);
  } finally {
    await server.close();
  }
});

test('environment credentials remain a working fallback', async () => {
  const { app, state } = setup({ environmentKey: 'environment-key' });
  const server = await listen(app);
  try {
    const config = (await fetch(`${server.url}/api/config`).then((response) => response.json())) as {
      environmentCredentialConfigured: boolean;
    };
    assert.equal(config.environmentCredentialConfigured, true);
    assert.doesNotMatch(JSON.stringify(config), /environment-key/);
    const response = await post(server.url, '/api/config/test', {});
    assert.equal(response.status, 200);
    assert.equal(((await response.json()) as { source: string }).source, 'environment');
    assert.deepEqual(state.keys, ['environment-key']);
  } finally {
    await server.close();
  }
});

test('six-agent workflow streams, respects dependencies and concurrency settings', async () => {
  const { app, state } = setup();
  const server = await listen(app);
  try {
    const sessionCookie = await configureSession(server.url, 'session-workflow-key');
    const response = await post(
      server.url,
      '/api/run',
      {
        prompt: 'Design a simple community workshop platform',
        concurrency: 2,
        maxOutputTokens: 512,
      },
      { Cookie: sessionCookie, 'X-Cerebras-Model': 'qwen-3.8-27b' },
    );
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /^text\/event-stream/);
    assert.equal(response.headers.get('cache-control'), 'no-store, no-transform');
    assert.equal(response.headers.get('x-accel-buffering'), 'no');
    const text = await response.text();
    const events = parseEvents(text);
    const starts = events.filter((event) => event.type === 'agent_start').map((event) => event.agent);
    assert.deepEqual(
      new Set(starts),
      new Set(['researcher', 'innovator', 'critic', 'engineer', 'strategist', 'synthesiser']),
    );
    assert.equal(events.filter((event) => event.type === 'agent_done').length, 6);
    assert.equal(events.find((event) => event.type === 'run_done')?.ok, true);
    assert.equal(state.maxActive, 2);
    assert.equal(
      state.calls.every((call) => call.model === 'qwen-3.8-27b' && call.maxTokens === 512),
      true,
    );

    const byRole = (role: string) => state.calls.find((call) => call.role === role)?.user ?? '';
    assert.match(byRole('critic'), /Researcher output/);
    assert.match(byRole('engineer'), /Innovator output/);
    assert.match(byRole('strategist'), /Critic output[\s\S]*Engineer output/);
    assert.match(byRole('synthesiser'), /Strategist output/);
    assert.doesNotMatch(text, /session-workflow-key/);

    const oneWide = setup();
    const singleServer = await listen(oneWide.app);
    try {
      const singleCookie = await configureSession(singleServer.url, 'session-single-key');
      const singleResponse = await post(
        singleServer.url,
        '/api/run',
        { prompt: 'Plan a short event', concurrency: 1, maxOutputTokens: 512 },
        { Cookie: singleCookie },
      );
      assert.equal(singleResponse.status, 200);
      await singleResponse.text();
      assert.equal(oneWide.state.maxActive, 1);
    } finally {
      await singleServer.close();
    }
  } finally {
    await server.close();
  }
});

test('cancelling a streamed run aborts active Cerebras streams', async () => {
  const { app, state } = setup();
  state.slow = true;
  const server = await listen(app);
  try {
    const sessionCookie = await configureSession(server.url, 'session-cancel-key');
    const controller = new AbortController();
    const response = await fetch(`${server.url}/api/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
      body: JSON.stringify({ prompt: 'Plan a focused project', concurrency: 2, maxOutputTokens: 512 }),
      signal: controller.signal,
    });
    assert.equal(response.status, 200);
    const reader = response.body?.getReader();
    assert.ok(reader);
    const decoder = new TextDecoder();
    let receivedStart = false;
    for (let attempt = 0; attempt < 8 && !receivedStart; attempt += 1) {
      const part = await reader.read();
      if (part.done) break;
      receivedStart = decoder.decode(part.value, { stream: true }).includes('"type":"agent_start"');
    }
    assert.equal(receivedStart, true);
    controller.abort();
    await reader.cancel().catch(() => undefined);
    for (let attempt = 0; attempt < 20 && state.aborted === 0; attempt += 1)
      await new Promise((resolve) => setTimeout(resolve, 10));
    assert.ok(state.aborted > 0, 'the API server should abort the underlying inference stream');
  } finally {
    await server.close();
  }
});

test('provider throttling is surfaced as a safe agent error without crashing the stream', async () => {
  const { app } = setup({ failRole: 'Strategist' });
  const server = await listen(app);
  try {
    const sessionCookie = await configureSession(server.url, 'session-failure-key');
    const response = await post(
      server.url,
      '/api/run',
      { prompt: 'Create a lightweight launch plan', concurrency: 2, maxOutputTokens: 512 },
      { Cookie: sessionCookie },
    );
    assert.equal(response.status, 200);
    const events = parseEvents(await response.text());
    const agentError = events.find((event) => event.type === 'agent_error');
    assert.equal(agentError?.code, 'rate_limit');
    assert.match(String(agentError?.error), /rate limit/i);
    assert.equal(
      events.some((event) => event.type === 'run_done'),
      true,
    );
    assert.equal(
      events.some((event) => event.agent === 'synthesiser' && event.type === 'agent_start'),
      false,
    );
  } finally {
    await server.close();
  }
});
