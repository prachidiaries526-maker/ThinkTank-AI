import express, { type Express, type Request, type Response, type NextFunction } from 'express';
import { randomUUID } from 'node:crypto';
import { systemPrompts, type AgentId } from './agents.js';

type CompletionStream = AsyncIterable<unknown> & { controller?: { abort: () => void } };
export type CerebrasClientLike = {
  models: { list: () => Promise<unknown> };
  chat: { completions: { create: (params: Record<string, unknown>) => Promise<CompletionStream> } };
};
export type ApiOptions = {
  getEnvironmentKey: () => string | undefined;
  defaultModel: string;
  createClient: (apiKey: string, timeoutMs: number) => CerebrasClientLike;
  requestTimeoutMs?: number;
};

type WorkflowResult = { text: string; ok: boolean; fatal: boolean };
type AgentMetric = {
  latencyMs: number;
  ttftMs: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  tokensPerSecond: number | null;
};
type ChunkShape = {
  choices?: Array<{ delta?: { content?: string | null; reasoning?: string | null } }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number } | null;
  time_info?: { completion_time?: number } | null;
};
type ModelShape = { id?: unknown; owned_by?: unknown };
type ErrorInfo = { status: number; code: string; message: string; fatal: boolean };

const maxPromptLength = 8_000;
const defaultTokenBudget = 1_200;
const maxTokenBudget = 8_192;
const defaultConcurrency = 2;
const maxConcurrency = 4;
const sessionCookie = 'thinktank_session';
const sessionLifetimeMs = 8 * 60 * 60 * 1_000;

type KeySession = { apiKey: string; expiresAt: number };

function sessionIdFromRequest(req: Request) {
  const cookieHeader = req.headers.cookie;
  if (!cookieHeader) return null;
  const cookie = cookieHeader
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${sessionCookie}=`));
  const id = cookie?.slice(sessionCookie.length + 1);
  return id && /^[0-9a-f-]{36}$/i.test(id) ? id : null;
}

function sessionCredential(req: Request, sessions: Map<string, KeySession>) {
  const id = sessionIdFromRequest(req);
  if (!id) return null;
  const session = sessions.get(id);
  if (!session) return null;
  if (session.expiresAt <= Date.now()) {
    sessions.delete(id);
    return null;
  }
  session.expiresAt = Date.now() + sessionLifetimeMs;
  return session.apiKey;
}

function setSessionCookie(res: Response, id: string) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.append(
    'Set-Cookie',
    `${sessionCookie}=${id}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${sessionLifetimeMs / 1_000}${secure}`,
  );
}

function clearSessionCookie(res: Response) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.append('Set-Cookie', `${sessionCookie}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure}`);
}

function readCredential(
  req: Request,
  options: ApiOptions,
  sessions: Map<string, KeySession>,
  allowRequestKey = true,
): { key: string; source: 'session' | 'environment' } | null {
  const supplied = req.header('x-cerebras-api-key');
  const suppliedKey = allowRequestKey ? supplied?.trim() : undefined;
  if (suppliedKey) return { key: suppliedKey, source: 'session' };
  const keyFromSession = sessionCredential(req, sessions);
  if (keyFromSession) return { key: keyFromSession, source: 'session' };
  const keyFromEnvironment = options.getEnvironmentKey()?.trim();
  return keyFromEnvironment ? { key: keyFromEnvironment, source: 'environment' } : null;
}

function keyIsValidFormat(key: string) {
  return key.length >= 8 && key.length <= 1_024 && !/\s/.test(key);
}

function modelId(req: Request, fallback: string): string | null {
  const raw = req.header('x-cerebras-model')?.trim() || fallback;
  return raw.length <= 128 && /^[\w./:-]+$/.test(raw) ? raw : null;
}

function safeError(error: unknown): ErrorInfo {
  const record = typeof error === 'object' && error !== null ? (error as Record<string, unknown>) : {};
  const status = typeof record.status === 'number' ? record.status : 0;
  const name = typeof record.name === 'string' ? record.name : '';
  const providerMessage = typeof record.message === 'string' ? record.message.toLowerCase() : '';
  if (name.includes('Timeout') || status === 408)
    return {
      status: 504,
      code: 'timeout',
      message: 'The Cerebras request timed out. Retry the run.',
      fatal: false,
    };
  if (status === 401)
    return {
      status: 401,
      code: 'authentication',
      message: 'Cerebras rejected this API key. Check the key and try again.',
      fatal: true,
    };
  if (status === 402 || /billing|payment|credit balance/.test(providerMessage))
    return {
      status: 402,
      code: 'billing',
      message: 'Cerebras reports a billing or credit issue for this account.',
      fatal: true,
    };
  if (status === 403)
    return {
      status: 403,
      code: 'access',
      message: 'This key does not have access to the selected Cerebras model.',
      fatal: true,
    };
  if (status === 429 && /quota|usage limit|insufficient/.test(providerMessage))
    return {
      status: 429,
      code: 'quota',
      message: 'Cerebras account quota is exhausted. Check usage and billing, then retry.',
      fatal: true,
    };
  if (status === 429)
    return {
      status: 429,
      code: 'rate_limit',
      message: 'Cerebras rate limit reached. Wait briefly, then retry.',
      fatal: true,
    };
  if (status === 400 || status === 404 || status === 422)
    return {
      status,
      code: 'model_or_request',
      message:
        'Cerebras rejected the selected model or request. Choose a model returned by the connection test.',
      fatal: true,
    };
  if (status >= 500)
    return {
      status: 502,
      code: 'provider',
      message: 'Cerebras is temporarily unavailable. Retry in a moment.',
      fatal: false,
    };
  return {
    status: 502,
    code: 'connection',
    message: 'Could not connect to Cerebras. Check the network and retry.',
    fatal: false,
  };
}

function sendEvent(res: Response, payload: Record<string, unknown>) {
  if (!res.writableEnded && !res.destroyed) res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

function modelsFromResponse(response: unknown) {
  const data =
    typeof response === 'object' && response !== null && 'data' in response
      ? (response as { data?: unknown }).data
      : [];
  if (!Array.isArray(data)) return [];
  return (data as ModelShape[]).flatMap((model) => {
    if (typeof model.id !== 'string' || model.id.length > 128 || !/^[\w./:-]+$/.test(model.id)) return [];
    return [
      { id: model.id, ownedBy: typeof model.owned_by === 'string' ? model.owned_by.slice(0, 80) : null },
    ];
  });
}

export function createApiApp(options: ApiOptions): Express {
  const app = express();
  const sessions = new Map<string, KeySession>();
  const sessionCleanup = setInterval(() => {
    const now = Date.now();
    for (const [id, session] of sessions) {
      if (session.expiresAt <= now) sessions.delete(id);
    }
  }, 60_000);
  sessionCleanup.unref();
  app.disable('x-powered-by');
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.use(express.json({ limit: '20kb' }));

  app.get('/api/config', (req, res) => {
    const hasSessionCredential = Boolean(sessionCredential(req, sessions));
    if (!hasSessionCredential && sessionIdFromRequest(req)) clearSessionCookie(res);
    res.json({
      environmentCredentialConfigured: Boolean(options.getEnvironmentKey()?.trim()),
      sessionCredentialConfigured: hasSessionCredential,
      defaultModel: options.defaultModel,
    });
  });

  app.post('/api/config/test', async (req, res) => {
    const credential = readCredential(req, options, sessions);
    if (!credential) {
      res.status(400).json({
        error: 'Enter a Cerebras API key or configure CEREBRAS_API_KEY on the server.',
        code: 'missing_key',
      });
      return;
    }
    if (!keyIsValidFormat(credential.key)) {
      res.status(400).json({
        error: 'The API key format is invalid. Check for spaces and try again.',
        code: 'invalid_key_format',
      });
      return;
    }
    try {
      const client = options.createClient(credential.key, options.requestTimeoutMs ?? 20_000);
      const models = modelsFromResponse(await client.models.list());
      if (models.length === 0) {
        res.status(502).json({
          error: 'The key connected, but Cerebras returned no available models for this account.',
          code: 'no_models',
        });
        return;
      }
      if (credential.source === 'session') {
        const id = sessionIdFromRequest(req) ?? randomUUID();
        sessions.set(id, { apiKey: credential.key, expiresAt: Date.now() + sessionLifetimeMs });
        setSessionCookie(res, id);
      }
      res.json({ ok: true, source: credential.source, models });
    } catch (error) {
      const detail = safeError(error);
      res.status(detail.status).json({ error: detail.message, code: detail.code });
    }
  });

  app.post('/api/config/remove', (req, res) => {
    const id = sessionIdFromRequest(req);
    if (id) sessions.delete(id);
    clearSessionCookie(res);
    res.json({ ok: true, environmentCredentialConfigured: Boolean(options.getEnvironmentKey()?.trim()) });
  });

  app.post('/api/run', async (req, res) => {
    const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim() : '';
    if (prompt.length < 3) {
      res
        .status(400)
        .json({ error: 'Enter a problem or idea with at least 3 characters.', code: 'invalid_prompt' });
      return;
    }
    if (prompt.length > maxPromptLength) {
      res.status(413).json({
        error: `Keep the prompt under ${maxPromptLength.toLocaleString()} characters.`,
        code: 'prompt_too_long',
      });
      return;
    }
    const credential = readCredential(req, options, sessions, false);
    if (!credential) {
      res.status(503).json({
        error:
          'No usable Cerebras key is configured. Open Settings to add a session key or configure the server environment key.',
        code: 'missing_key',
      });
      return;
    }
    if (!keyIsValidFormat(credential.key)) {
      res.status(400).json({
        error: 'The API key format is invalid. Check for spaces and try again.',
        code: 'invalid_key_format',
      });
      return;
    }
    const selectedModel = modelId(req, options.defaultModel);
    if (!selectedModel) {
      res.status(400).json({ error: 'Choose a valid Cerebras model ID.', code: 'invalid_model' });
      return;
    }
    const maxOutputTokens =
      req.body?.maxOutputTokens === undefined ? defaultTokenBudget : Number(req.body.maxOutputTokens);
    const concurrency =
      req.body?.concurrency === undefined ? defaultConcurrency : Number(req.body.concurrency);
    if (!Number.isInteger(maxOutputTokens) || maxOutputTokens < 128 || maxOutputTokens > maxTokenBudget) {
      res.status(400).json({
        error: `Maximum output tokens must be an integer from 128 to ${maxTokenBudget}.`,
        code: 'invalid_token_budget',
      });
      return;
    }
    if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > maxConcurrency) {
      res.status(400).json({
        error: `Concurrency must be an integer from 1 to ${maxConcurrency}.`,
        code: 'invalid_concurrency',
      });
      return;
    }

    const client = options.createClient(credential.key, options.requestTimeoutMs ?? 60_000);
    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store, no-transform');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    let disconnected = false;
    const activeStreams = new Set<CompletionStream>();
    const heartbeat = setInterval(() => res.write(': keep-alive\n\n'), 15_000);
    res.on('close', () => {
      clearInterval(heartbeat);
      if (res.writableEnded) return;
      disconnected = true;
      for (const stream of activeStreams) stream.controller?.abort();
    });

    const results = new Map<AgentId, WorkflowResult>();
    let parallelStageMs = 0;
    let sequentialStageMs = 0;
    const runStarted = performance.now();

    const runAgent = async (id: AgentId, task: string): Promise<WorkflowResult> => {
      if (disconnected) return { text: '', ok: false, fatal: false };
      sendEvent(res, { type: 'agent_start', agent: id });
      const started = performance.now();
      let firstTokenAt: number | null = null;
      let inputTokens: number | null = null;
      let outputTokens: number | null = null;
      let completionSeconds: number | null = null;
      let text = '';
      let streamHandle: CompletionStream | null = null;
      try {
        const stream = await client.chat.completions.create({
          model: selectedModel,
          messages: [
            { role: 'system', content: systemPrompts[id] },
            { role: 'user', content: task },
          ],
          stream: true,
          max_completion_tokens: maxOutputTokens,
          reasoning_effort: 'low',
          temperature: 0.65,
        });
        if (disconnected) {
          stream.controller?.abort();
          return { text, ok: false, fatal: false };
        }
        streamHandle = stream;
        activeStreams.add(stream);
        for await (const rawChunk of stream) {
          if (disconnected) break;
          const chunk = rawChunk as ChunkShape;
          const delta = chunk.choices?.[0]?.delta;
          if (
            (typeof delta?.reasoning === 'string' && delta.reasoning.length > 0) ||
            (typeof delta?.content === 'string' && delta.content.length > 0)
          ) {
            firstTokenAt ??= performance.now();
          }
          if (typeof delta?.content === 'string' && delta.content.length > 0) {
            text += delta.content;
            sendEvent(res, { type: 'agent_delta', agent: id, content: delta.content });
          }
          if (typeof chunk.usage?.prompt_tokens === 'number') inputTokens = chunk.usage.prompt_tokens;
          if (typeof chunk.usage?.completion_tokens === 'number')
            outputTokens = chunk.usage.completion_tokens;
          if (typeof chunk.time_info?.completion_time === 'number')
            completionSeconds = chunk.time_info.completion_time;
        }
        const ended = performance.now();
        if (disconnected) return { text, ok: false, fatal: false };
        const metrics: AgentMetric = {
          latencyMs: Math.round(ended - started),
          ttftMs: firstTokenAt === null ? null : Math.round(firstTokenAt - started),
          inputTokens,
          outputTokens,
          tokensPerSecond:
            outputTokens !== null && completionSeconds !== null && completionSeconds > 0
              ? Math.round((outputTokens / completionSeconds) * 10) / 10
              : null,
        };
        sendEvent(res, { type: 'agent_done', agent: id, metrics });
        return { text, ok: true, fatal: false };
      } catch (error) {
        const detail = safeError(error);
        sendEvent(res, { type: 'agent_error', agent: id, error: detail.message, code: detail.code });
        return { text, ok: false, fatal: detail.fatal };
      } finally {
        if (streamHandle) activeStreams.delete(streamHandle);
      }
    };

    const executeStage = async (phase: string, jobs: Array<{ id: AgentId; task: string }>) => {
      sendEvent(res, { type: 'phase', phase });
      const stageStarted = performance.now();
      let nextIndex = 0;
      const worker = async () => {
        while (!disconnected) {
          const jobIndex = nextIndex++;
          if (jobIndex >= jobs.length) return;
          const job = jobs[jobIndex];
          if (!job) return;
          const result = await runAgent(job.id, job.task);
          results.set(job.id, result);
        }
      };
      await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, () => worker()));
      const durationMs = Math.round(performance.now() - stageStarted);
      const mode = jobs.length > 1 && concurrency > 1 ? 'parallel' : 'sequential';
      if (mode === 'parallel') parallelStageMs += durationMs;
      else sequentialStageMs += durationMs;
      sendEvent(res, { type: 'phase_done', phase, durationMs, mode });
      return jobs.some((job) => results.get(job.id)?.fatal);
    };

    const partial = (id: AgentId) => results.get(id)?.text || '[This agent did not return a response.]';
    const intro = `Original problem / idea:\n${prompt}\n\n`;
    try {
      sendEvent(res, { type: 'workflow_start', concurrency, maxOutputTokens, model: selectedModel });
      const fatalDiscovery = await executeStage('discovery', [
        {
          id: 'researcher',
          task: `${intro}Analyze the context, knowns, assumptions, unknowns, and evidence the user could gather. You cannot browse or search.`,
        },
        {
          id: 'innovator',
          task: `${intro}Develop distinct approaches and recommend one promising direction with tradeoffs.`,
        },
      ]);
      if (disconnected) return;
      if (fatalDiscovery) {
        sendEvent(res, {
          type: 'run_done',
          ok: false,
          ...summarizeRun(runStarted, results, parallelStageMs, sequentialStageMs),
        });
        return;
      }

      const firstPair = `${intro}Researcher:\n${partial('researcher')}\n\nInnovator:\n${partial('innovator')}`;
      const fatalReview = await executeStage('review', [
        {
          id: 'critic',
          task: `${firstPair}\n\nFind the most important risks, gaps, unsupported claims, and assumptions to test.`,
        },
        {
          id: 'engineer',
          task: `${firstPair}\n\nTurn the promising direction into a feasible design or operating approach. Cover components, data flow, constraints, and a small first milestone.`,
        },
      ]);
      if (disconnected) return;
      if (fatalReview) {
        sendEvent(res, {
          type: 'run_done',
          ok: false,
          ...summarizeRun(runStarted, results, parallelStageMs, sequentialStageMs),
        });
        return;
      }

      const teamContext = `${firstPair}\n\nCritic:\n${partial('critic')}\n\nEngineer:\n${partial('engineer')}`;
      const fatalStrategy = await executeStage('strategy', [
        {
          id: 'strategist',
          task: `${teamContext}\n\nCreate an ordered and measurable action plan. Carry forward important risks and unknowns.`,
        },
      ]);
      if (disconnected) return;
      if (fatalStrategy) {
        sendEvent(res, {
          type: 'run_done',
          ok: false,
          ...summarizeRun(runStarted, results, parallelStageMs, sequentialStageMs),
        });
        return;
      }

      const allBriefs = `${teamContext}\n\nStrategist:\n${partial('strategist')}`;
      await executeStage('synthesis', [
        {
          id: 'synthesiser',
          task: `${allBriefs}\n\nSynthesize a clear answer with recommendation, rationale, action plan, risks and mitigations, and first step. Keep uncertainties visible.`,
        },
      ]);
      if (!disconnected) {
        const summary = summarizeRun(runStarted, results, parallelStageMs, sequentialStageMs);
        sendEvent(res, { type: 'run_done', ok: results.get('synthesiser')?.ok ?? false, ...summary });
      }
    } finally {
      clearInterval(heartbeat);
      if (!disconnected && !res.writableEnded) res.end();
    }
  });

  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const status =
      typeof error === 'object' && error !== null && 'status' in error
        ? Number((error as { status?: number }).status)
        : 500;
    const message =
      status === 413
        ? 'Request body is too large.'
        : status === 400
          ? 'Request body must be valid JSON.'
          : 'The server hit an unexpected error.';
    res
      .status(status >= 400 && status < 600 ? status : 500)
      .json({ error: message, code: status === 413 ? 'body_too_large' : 'invalid_json' });
  });

  return app;
}

function summarizeRun(
  started: number,
  results: Map<AgentId, WorkflowResult>,
  parallelStageMs: number,
  sequentialStageMs: number,
) {
  const succeeded = [...results.values()].filter((result) => result.ok).length;
  const failed = [...results.values()].filter((result) => !result.ok).length;
  return {
    metrics: {
      totalResponseMs: Math.round(performance.now() - started),
      parallelStageMs,
      sequentialStageMs,
      succeededAgents: succeeded,
      failedAgents: failed,
    },
  };
}
