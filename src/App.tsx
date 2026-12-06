import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  Activity,
  ArrowDownToLine,
  ArrowRight,
  Atom,
  BrainCircuit,
  Check,
  CheckCircle2,
  ChevronRight,
  CircleAlert,
  Clock3,
  Code2,
  Copy,
  Download,
  Eye,
  EyeOff,
  FlaskConical,
  KeyRound,
  Lightbulb,
  LoaderCircle,
  Menu,
  Moon,
  Orbit,
  Play,
  RotateCcw,
  Route,
  Settings2,
  ShieldCheck,
  Sparkles,
  Sun,
  Telescope,
  WandSparkles,
  X,
  Zap,
} from 'lucide-react';

type AgentId = 'researcher' | 'innovator' | 'critic' | 'engineer' | 'strategist' | 'synthesiser';
type AgentStatus = 'idle' | 'queued' | 'running' | 'complete' | 'error' | 'cancelled';
type AgentMetrics = {
  latencyMs: number;
  ttftMs: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  tokensPerSecond: number | null;
};
type AgentState = {
  status: AgentStatus;
  content: string;
  metrics: AgentMetrics | null;
  error: string | null;
};
type ModelOption = { id: string; ownedBy: string | null };
type RunSummary = {
  totalResponseMs: number;
  parallelStageMs: number;
  sequentialStageMs: number;
  succeededAgents: number;
  failedAgents: number;
};
type StreamEvent = {
  type: string;
  agent?: AgentId;
  content?: string;
  error?: string;
  code?: string;
  phase?: 'discovery' | 'review' | 'strategy' | 'synthesis';
  mode?: 'parallel' | 'sequential';
  durationMs?: number;
  metrics?: AgentMetrics | RunSummary;
  concurrency?: number;
  maxOutputTokens?: number;
  model?: string;
  ok?: boolean;
};
type ConfigInfo = {
  environmentCredentialConfigured: boolean;
  sessionCredentialConfigured: boolean;
  defaultModel: string;
};
type TestResult = { ok: true; source: 'session' | 'environment'; models: ModelOption[] };
type TestError = Error & { code?: string };

const DEFAULT_MODEL = 'gpt-oss-120b';
const agentIds: AgentId[] = ['researcher', 'innovator', 'critic', 'engineer', 'strategist', 'synthesiser'];
const initialAgent = (): AgentState => ({ status: 'idle', content: '', metrics: null, error: null });
const initialAgents = (): Record<AgentId, AgentState> =>
  Object.fromEntries(agentIds.map((id) => [id, initialAgent()])) as Record<AgentId, AgentState>;

const agentMeta: Record<
  AgentId,
  { name: string; role: string; description: string; icon: typeof Telescope; tone: string; number: string }
> = {
  researcher: {
    name: 'Researcher',
    role: 'GROUND THE PROBLEM',
    description: 'Maps context, assumptions and unknowns.',
    icon: Telescope,
    tone: 'violet',
    number: '01',
  },
  innovator: {
    name: 'Innovator',
    role: 'OPEN NEW PATHS',
    description: 'Explores fresh options and ideas.',
    icon: Lightbulb,
    tone: 'cyan',
    number: '02',
  },
  critic: {
    name: 'Critic',
    role: 'PRESSURE TEST',
    description: 'Finds risks, gaps and weak assumptions.',
    icon: ShieldCheck,
    tone: 'rose',
    number: '03',
  },
  engineer: {
    name: 'Engineer',
    role: 'DESIGN A WAY TO BUILD',
    description: 'Turns ideas into a feasible design.',
    icon: Code2,
    tone: 'green',
    number: '04',
  },
  strategist: {
    name: 'Strategist',
    role: 'MAKE IT ACTIONABLE',
    description: 'Turns the team’s work into clear steps.',
    icon: Route,
    tone: 'blue',
    number: '05',
  },
  synthesiser: {
    name: 'Synthesiser',
    role: 'THE TEAM’S ANSWER',
    description: 'Combines six perspectives into one plan.',
    icon: Sparkles,
    tone: 'gold',
    number: '06',
  },
};

const suggestions = [
  'Launch a community product with a small team',
  'Make my weekly planning system stick',
  'Find a fresh angle for a climate startup',
];

async function testProvider(key?: string): Promise<TestResult> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (key) headers['X-Cerebras-API-Key'] = key;
  const response = await fetch('/api/config/test', { method: 'POST', headers, body: '{}' });
  const body = (await response.json().catch(() => ({}))) as {
    ok?: boolean;
    source?: TestResult['source'];
    models?: ModelOption[];
    error?: string;
    code?: string;
  };
  if (!response.ok || !body.ok) {
    const failure = new Error(body.error || `Connection test failed (${response.status}).`) as TestError;
    failure.code = body.code;
    throw failure;
  }
  return { ok: true, source: body.source ?? (key ? 'session' : 'environment'), models: body.models ?? [] };
}

function formatMetric(value: number | null | undefined, unit = '') {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return `${value.toLocaleString()}${unit}`;
}

function App() {
  const [page, setPage] = useState<'workspace' | 'settings'>('workspace');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');
  const [prompt, setPrompt] = useState('');
  const [agents, setAgents] = useState<Record<AgentId, AgentState>>(initialAgents);
  const [isRunning, setIsRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [environmentConfigured, setEnvironmentConfigured] = useState(false);
  const [environmentUsable, setEnvironmentUsable] = useState(false);
  const [hasSessionCredential, setHasSessionCredential] = useState(false);
  const [sessionUsable, setSessionUsable] = useState(false);
  const [providerLoading, setProviderLoading] = useState(true);
  const [providerError, setProviderError] = useState<string | null>(null);
  const [draftKey, setDraftKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [testingConnection, setTestingConnection] = useState(false);
  const [models, setModels] = useState<ModelOption[]>([]);
  const [model, setModel] = useState(DEFAULT_MODEL);
  const [maxConcurrency, setMaxConcurrency] = useState(2);
  const [maxOutputTokens, setMaxOutputTokens] = useState(1_200);
  const [phase, setPhase] = useState<NonNullable<StreamEvent['phase']> | null>(null);
  const [phaseDurations, setPhaseDurations] = useState<
    Record<string, { durationMs: number; mode: 'parallel' | 'sequential' }>
  >({});
  const [runSummary, setRunSummary] = useState<RunSummary | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const abortRef = useRef<AbortController | null>(null);
  const startedAtRef = useRef<number | null>(null);

  useEffect(() => {
    let active = true;
    const initialise = async () => {
      try {
        const response = await fetch('/api/config');
        if (!response.ok) throw new Error('Could not read API configuration from the server.');
        const info = (await response.json()) as ConfigInfo;
        if (!active) return;
        setEnvironmentConfigured(info.environmentCredentialConfigured);
        setHasSessionCredential(info.sessionCredentialConfigured);
        setModel(info.defaultModel || DEFAULT_MODEL);
        if (info.environmentCredentialConfigured || info.sessionCredentialConfigured) {
          try {
            const result = await testProvider();
            if (!active) return;
            if (result.source === 'session') {
              setHasSessionCredential(true);
              setSessionUsable(true);
            } else {
              setEnvironmentUsable(true);
            }
            setModels(result.models);
            setModel((current) =>
              result.models.some((entry) => entry.id === current)
                ? current
                : (result.models[0]?.id ?? info.defaultModel),
            );
          } catch (caught) {
            if (active)
              setProviderError(
                caught instanceof Error ? caught.message : 'The environment key could not be validated.',
              );
          }
        }
      } catch (caught) {
        if (active)
          setProviderError(caught instanceof Error ? caught.message : 'Could not read API configuration.');
      } finally {
        if (active) setProviderLoading(false);
      }
    };
    void initialise();
    return () => {
      active = false;
      abortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!isRunning || startedAtRef.current === null) return;
    const tick = () => setElapsed((Date.now() - (startedAtRef.current ?? Date.now())) / 1000);
    tick();
    const interval = window.setInterval(tick, 100);
    return () => window.clearInterval(interval);
  }, [isRunning]);

  const hasResult = useMemo(() => agentIds.some((id) => agents[id].content.length > 0), [agents]);
  const hasActivity = useMemo(() => agentIds.some((id) => agents[id].status !== 'idle'), [agents]);
  const providerAvailable = Boolean(sessionUsable || environmentUsable);
  const allAgentOutputs = useMemo(
    () =>
      agentIds
        .filter((id) => agents[id].content || agents[id].error)
        .map((id) => `## ${agentMeta[id].name}\n\n${agents[id].content || `*${agents[id].error}*`}`)
        .join('\n\n---\n\n'),
    [agents],
  );
  const aggregateTokens = useMemo(() => {
    const measured = agentIds
      .map((id) => agents[id].metrics)
      .filter((metric): metric is AgentMetrics => Boolean(metric));
    const input =
      measured.length === agentIds.length && measured.every((metric) => metric.inputTokens !== null)
        ? measured.reduce((sum, metric) => sum + (metric.inputTokens ?? 0), 0)
        : null;
    const output =
      measured.length === agentIds.length && measured.every((metric) => metric.outputTokens !== null)
        ? measured.reduce((sum, metric) => sum + (metric.outputTokens ?? 0), 0)
        : null;
    return { input, output };
  }, [agents]);

  const handleEvent = useCallback((event: StreamEvent) => {
    if (event.type === 'phase' && event.phase) setPhase(event.phase);
    if (event.type === 'phase_done' && event.phase && event.durationMs !== undefined && event.mode) {
      setPhaseDurations((current) => ({
        ...current,
        [event.phase!]: { durationMs: event.durationMs!, mode: event.mode! },
      }));
    }
    if (event.type === 'agent_start' && event.agent) {
      setAgents((current) => ({
        ...current,
        [event.agent!]: { ...current[event.agent!], status: 'running', error: null },
      }));
    }
    if (event.type === 'agent_delta' && event.agent && typeof event.content === 'string') {
      setAgents((current) => ({
        ...current,
        [event.agent!]: { ...current[event.agent!], content: current[event.agent!].content + event.content },
      }));
    }
    if (event.type === 'agent_done' && event.agent) {
      setAgents((current) => ({
        ...current,
        [event.agent!]: {
          ...current[event.agent!],
          status: 'complete',
          metrics: (event.metrics as AgentMetrics) ?? null,
        },
      }));
    }
    if (event.type === 'agent_error' && event.agent) {
      setAgents((current) => ({
        ...current,
        [event.agent!]: {
          ...current[event.agent!],
          status: 'error',
          error: event.error ?? 'This agent failed.',
        },
      }));
    }
    if (event.type === 'run_done') {
      setRunSummary((event.metrics as RunSummary) ?? null);
      setIsRunning(false);
    }
  }, []);

  const testConnection = async () => {
    if (testingConnection) return;
    const candidate = draftKey.trim() || undefined;
    if (!candidate && !hasSessionCredential && !environmentConfigured) {
      setProviderError('Enter a Cerebras API key to test the connection.');
      return;
    }
    if (candidate && (candidate.length < 8 || candidate.length > 1_024 || /\s/.test(candidate))) {
      setProviderError('Check the API key format. It must be 8–1,024 characters without spaces.');
      return;
    }
    setTestingConnection(true);
    setProviderError(null);
    try {
      const result = await testProvider(candidate);
      if (result.source === 'session') {
        setHasSessionCredential(true);
        setSessionUsable(true);
      } else {
        setEnvironmentUsable(true);
      }
      setModels(result.models);
      setModel((current) =>
        result.models.some((entry) => entry.id === current) ? current : (result.models[0]?.id ?? current),
      );
      setDraftKey('');
      setShowKey(false);
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : 'Connection test failed.';
      setProviderError(
        hasSessionCredential && draftKey.trim()
          ? `${message} The current session key remains active until a replacement passes the test.`
          : message,
      );
    } finally {
      setTestingConnection(false);
    }
  };

  const removeSessionKey = async () => {
    try {
      const response = await fetch('/api/config/remove', { method: 'POST' });
      if (!response.ok) throw new Error('Could not remove the session key. Retry the action.');
      setHasSessionCredential(false);
      setSessionUsable(false);
      setDraftKey('');
      setShowKey(false);
      setProviderError(
        environmentUsable
          ? 'Session key removed. The validated server environment key is active.'
          : 'Session key removed. Add a key or configure the server environment key to run agents.',
      );
    } catch (caught) {
      setProviderError(caught instanceof Error ? caught.message : 'Could not remove the session key.');
    }
  };

  const run = useCallback(
    async (event?: FormEvent) => {
      event?.preventDefault();
      const cleanPrompt = prompt.trim();
      if (cleanPrompt.length < 3 || isRunning) return;
      if (!providerAvailable) {
        setError('Configure and test a Cerebras API key in Settings before running the agents.');
        setPage('settings');
        return;
      }
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      setAgents(
        Object.fromEntries(agentIds.map((id) => [id, { ...initialAgent(), status: 'queued' }])) as Record<
          AgentId,
          AgentState
        >,
      );
      setPhaseDurations({});
      setRunSummary(null);
      setError(null);
      setPhase('discovery');
      setElapsed(0);
      startedAtRef.current = Date.now();
      setIsRunning(true);

      try {
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          'X-Cerebras-Model': model,
        };
        const response = await fetch('/api/run', {
          method: 'POST',
          headers,
          body: JSON.stringify({ prompt: cleanPrompt, concurrency: maxConcurrency, maxOutputTokens }),
          signal: controller.signal,
        });
        if (!response.ok) {
          const body = (await response.json().catch(() => ({}))) as { error?: string };
          throw new Error(body.error || `Request failed (${response.status}).`);
        }
        if (!response.body) throw new Error('This browser could not open the streaming response.');

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let receivedDone = false;
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const packets = buffer.split(/\r?\n\r?\n/);
          buffer = packets.pop() ?? '';
          for (const packet of packets) {
            const dataLine = packet.split(/\r?\n/).find((line) => line.startsWith('data:'));
            if (!dataLine) continue;
            try {
              const payload = JSON.parse(dataLine.slice(5).trim()) as StreamEvent;
              handleEvent(payload);
              if (payload.type === 'run_done') receivedDone = true;
            } catch {
              // Ignore malformed frames and continue with valid stream events.
            }
          }
        }
        if (!receivedDone && !controller.signal.aborted)
          throw new Error('The stream ended before the workflow completed. Retry the run.');
      } catch (caught) {
        if (caught instanceof DOMException && caught.name === 'AbortError') return;
        setError(caught instanceof Error ? caught.message : 'Something went wrong while running the team.');
      } finally {
        if (!controller.signal.aborted) setIsRunning(false);
        if (abortRef.current === controller) abortRef.current = null;
      }
    },
    [handleEvent, isRunning, maxConcurrency, maxOutputTokens, model, prompt, providerAvailable],
  );

  const cancelRun = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setAgents(
      (current) =>
        Object.fromEntries(
          agentIds.map((id) => [
            id,
            {
              ...current[id],
              status:
                current[id].status === 'running' || current[id].status === 'queued'
                  ? 'cancelled'
                  : current[id].status,
            },
          ]),
        ) as Record<AgentId, AgentState>,
    );
    setIsRunning(false);
    setError('Run cancelled. Completed agent output is still available.');
  };

  const reset = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setIsRunning(false);
    startedAtRef.current = null;
    setElapsed(0);
    setAgents(initialAgents());
    setPrompt('');
    setPhase(null);
    setPhaseDurations({});
    setRunSummary(null);
    setError(null);
  };

  const copyText = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      window.setTimeout(() => setCopied(null), 1_500);
    } catch {
      setError('Clipboard access is unavailable in this browser.');
    }
  };

  const exportMarkdown = () => {
    if (!hasResult) return;
    const markdown = `# ThinkTank AI — Session Notes\n\n**Prompt**\n\n${prompt.trim()}\n\n**Model:** ${model}\n\n${allAgentOutputs}\n`;
    const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'thinktank-session.md';
    link.click();
    URL.revokeObjectURL(url);
  };

  const statusLabel = providerAvailable ? (sessionUsable ? 'SESSION KEY' : 'ENV KEY') : 'SETUP REQUIRED';
  const workflowPhase = !isRunning && hasResult ? 'complete' : phase;

  return (
    <main className={`app-shell ${theme === 'light' ? 'theme-light' : ''}`}>
      <div className="ambient ambient-one" />
      <div className="ambient ambient-two" />
      <div className={`app-layout ${sidebarCollapsed ? 'sidebar-is-collapsed' : ''}`}>
        <Sidebar
          collapsed={sidebarCollapsed}
          setCollapsed={setSidebarCollapsed}
          page={page}
          setPage={setPage}
          theme={theme}
          setTheme={setTheme}
          providerAvailable={providerAvailable}
        />
        <div className="app-main">
          <header className="topbar">
            <div className="topbar-leading">
              <button
                className="mobile-menu icon-button"
                type="button"
                onClick={() => setSidebarCollapsed((value) => !value)}
                aria-label="Toggle navigation"
              >
                <Menu size={18} />
              </button>
              <div className="page-crumb">
                <span>THINKTANK</span>
                <ChevronRight size={12} />
                <strong>{page === 'workspace' ? 'AI WORKSPACE' : 'SETTINGS'}</strong>
              </div>
            </div>
            <div className="topbar-right">
              <div className={`model-pill ${providerAvailable ? '' : 'model-pill-offline'}`}>
                <span className="status-dot" /> CEREBRAS <span className="pill-divider">/</span> {statusLabel}
              </div>
              <div className="workspace-avatar" title="Local workspace">
                P
              </div>
            </div>
          </header>

          <div className="page-wrap" id="top">
            {page === 'workspace' ? (
              <>
                <section className="intro-row">
                  <div>
                    <div className="eyebrow">
                      <span className="eyebrow-line" /> MULTI-AGENT THINKING SPACE
                    </div>
                    <h1>
                      Good ideas get <span>better together.</span>
                    </h1>
                    <p className="intro-copy">
                      One question. Six distinct perspectives. A clearer way forward.
                    </p>
                  </div>
                  <div className="intro-side-note">
                    <Orbit size={15} /> Cerebras-powered team
                  </div>
                </section>

                <section className="workspace-grid">
                  <aside className="input-column">
                    <div className="section-kicker">
                      <span>01</span> START WITH A QUESTION
                    </div>
                    <form className="prompt-card" onSubmit={run}>
                      <div className="prompt-card-top">
                        <div className="prompt-spark">
                          <WandSparkles size={16} />
                        </div>
                        <span>YOUR BRIEF</span>
                        <span className="character-count">{prompt.length.toLocaleString()} / 8,000</span>
                      </div>
                      <label className="sr-only" htmlFor="prompt">
                        What would you like the team to think through?
                      </label>
                      <textarea
                        id="prompt"
                        maxLength={8_000}
                        value={prompt}
                        onChange={(event) => setPrompt(event.target.value)}
                        onKeyDown={(event) => {
                          if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') void run();
                        }}
                        placeholder="What are you trying to solve, build, or figure out? Give the team a little context…"
                        rows={8}
                        disabled={isRunning}
                      />
                      <div className="prompt-card-bottom">
                        <div className="keyboard-hint">
                          <span>⌘</span> + <span>↵</span> to run
                        </div>
                        {hasActivity && !isRunning && (
                          <button
                            type="button"
                            className="icon-button small-button"
                            aria-label="Reset workspace"
                            title="Reset"
                            onClick={reset}
                          >
                            <RotateCcw size={15} />
                          </button>
                        )}
                      </div>
                      <button
                        className="run-button"
                        type="submit"
                        disabled={prompt.trim().length < 3 || isRunning || !providerAvailable}
                      >
                        {isRunning ? (
                          <>
                            <LoaderCircle className="spin" size={17} /> Thinking together…
                          </>
                        ) : (
                          <>
                            <Play size={15} fill="currentColor" /> Start Analysis <ArrowRight size={16} />
                          </>
                        )}
                      </button>
                      {!providerAvailable && (
                        <button
                          className="config-note config-link"
                          type="button"
                          onClick={() => setPage('settings')}
                        >
                          <KeyRound size={14} /> Add and test a Cerebras API key in Settings.
                        </button>
                      )}
                      {providerAvailable && (
                        <div className="secure-note">
                          <span className="secure-dot" />{' '}
                          {sessionUsable
                            ? 'Session key is held in server memory only'
                            : 'Using the server environment key'}
                        </div>
                      )}
                    </form>

                    <AnimatePresence>
                      {error && (
                        <motion.div
                          className="global-error"
                          initial={{ opacity: 0, y: 5 }}
                          animate={{ opacity: 1, y: 0 }}
                          exit={{ opacity: 0, y: -5 }}
                        >
                          <CircleAlert size={14} /> {error}
                        </motion.div>
                      )}
                    </AnimatePresence>

                    {!hasActivity && (
                      <div className="suggestions-block">
                        <div className="section-kicker suggestions-kicker">OR TRY A STARTING POINT</div>
                        <div className="suggestion-list">
                          {suggestions.map((suggestion) => (
                            <button
                              className="suggestion"
                              key={suggestion}
                              type="button"
                              disabled={isRunning}
                              onClick={() => setPrompt(suggestion)}
                            >
                              <span>{suggestion}</span>
                              <ChevronRight size={15} />
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {hasActivity && (
                      <motion.div
                        className="session-tools"
                        initial={{ opacity: 0, y: 8 }}
                        animate={{ opacity: 1, y: 0 }}
                      >
                        <div className="session-tools-heading">
                          <span className="section-kicker">SESSION TOOLS</span>
                          <span className="session-elapsed">
                            <Clock3 size={13} /> {elapsed.toFixed(1)}s
                          </span>
                        </div>
                        {isRunning && (
                          <button className="tool-row cancel-row" type="button" onClick={cancelRun}>
                            <span className="tool-icon">
                              <X size={15} />
                            </span>
                            <span>Cancel run</span>
                          </button>
                        )}
                        <button
                          className="tool-row"
                          type="button"
                          disabled={!hasResult}
                          onClick={() => void copyText(allAgentOutputs, 'all')}
                        >
                          <span className="tool-icon">
                            {copied === 'all' ? <Check size={15} /> : <Copy size={15} />}
                          </span>
                          <span>{copied === 'all' ? 'Copied all notes' : 'Copy all notes'}</span>
                          <ArrowDownToLine size={14} className="tool-arrow" />
                        </button>
                        <button
                          className="tool-row"
                          type="button"
                          disabled={!hasResult}
                          onClick={exportMarkdown}
                        >
                          <span className="tool-icon">
                            <Download size={15} />
                          </span>
                          <span>Export as Markdown</span>
                          <ArrowDownToLine size={14} className="tool-arrow" />
                        </button>
                        <button
                          className="tool-row"
                          type="button"
                          disabled={isRunning || !prompt.trim()}
                          onClick={() => void run()}
                        >
                          <span className="tool-icon">
                            <RotateCcw size={15} />
                          </span>
                          <span>Retry this run</span>
                          <ArrowDownToLine size={14} className="tool-arrow" />
                        </button>
                        <button
                          className="tool-row reset-row"
                          type="button"
                          disabled={isRunning}
                          onClick={reset}
                        >
                          <span className="tool-icon">
                            <Atom size={15} />
                          </span>
                          <span>Reset workspace</span>
                        </button>
                      </motion.div>
                    )}

                    {providerLoading && (
                      <div className="provider-checking">
                        <LoaderCircle size={13} className="spin" /> Checking provider configuration…
                      </div>
                    )}
                  </aside>

                  <section className="team-column" aria-label="Agent workflow and responses">
                    <div className="team-heading">
                      <div>
                        <div className="section-kicker">
                          <span>02</span> THINKING IN PARALLEL
                        </div>
                        <h2>The team room</h2>
                      </div>
                      <div className="agent-count">
                        <span className="count-icon">
                          <Activity size={14} />
                        </span>{' '}
                        6 agents <span className="count-separator">·</span> max {maxConcurrency} concurrent
                      </div>
                    </div>

                    <Workflow phase={workflowPhase} agents={agents} />

                    {!providerAvailable && (
                      <SetupCard
                        loading={providerLoading}
                        hasEnvironmentKey={environmentConfigured}
                        providerError={providerError}
                        onOpenSettings={() => setPage('settings')}
                      />
                    )}

                    <div className="agent-grid">
                      {agentIds.map((id, index) => (
                        <AgentCard
                          key={id}
                          id={id}
                          state={agents[id]}
                          index={index}
                          copied={copied === id}
                          onCopy={() => void copyText(agents[id].content, id)}
                        />
                      ))}
                    </div>

                    {runSummary && (
                      <RunAnalytics
                        summary={runSummary}
                        tokens={aggregateTokens}
                        phaseDurations={phaseDurations}
                      />
                    )}
                  </section>
                </section>

                <footer className="footer">
                  <span>
                    <Zap size={13} fill="currentColor" /> ThinkTank AI — Powered by Cerebras · Built with
                    OpenAI Codex.
                  </span>
                  <span>Think clearly. Move with intent.</span>
                </footer>
              </>
            ) : (
              <SettingsPage
                draftKey={draftKey}
                setDraftKey={setDraftKey}
                showKey={showKey}
                setShowKey={setShowKey}
                hasSessionKey={hasSessionCredential}
                sessionUsable={sessionUsable}
                environmentConfigured={environmentConfigured}
                environmentUsable={environmentUsable}
                providerLoading={providerLoading}
                providerError={providerError}
                testingConnection={testingConnection}
                onTestConnection={() => void testConnection()}
                onRemoveSessionKey={removeSessionKey}
                models={models}
                model={model}
                setModel={setModel}
                maxConcurrency={maxConcurrency}
                setMaxConcurrency={setMaxConcurrency}
                maxOutputTokens={maxOutputTokens}
                setMaxOutputTokens={setMaxOutputTokens}
                theme={theme}
                setTheme={setTheme}
              />
            )}
          </div>
        </div>
      </div>
    </main>
  );
}

function Sidebar({
  collapsed,
  setCollapsed,
  page,
  setPage,
  theme,
  setTheme,
  providerAvailable,
}: {
  collapsed: boolean;
  setCollapsed: (update: (value: boolean) => boolean) => void;
  page: 'workspace' | 'settings';
  setPage: (page: 'workspace' | 'settings') => void;
  theme: 'dark' | 'light';
  setTheme: (theme: 'dark' | 'light') => void;
  providerAvailable: boolean;
}) {
  return (
    <aside className={`sidebar ${collapsed ? 'sidebar-collapsed' : ''}`}>
      <div className="sidebar-brand-row">
        <a href="#top" className="brand" aria-label="ThinkTank AI home">
          <span className="brand-mark">
            <BrainCircuit size={21} strokeWidth={1.7} />
          </span>
          {!collapsed && (
            <>
              <span className="brand-word">
                thinktank<span>.</span>
              </span>
              <span className="brand-ai">AI</span>
            </>
          )}
        </a>
        <button
          className="collapse-button icon-button"
          type="button"
          onClick={() => setCollapsed((value) => !value)}
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        >
          <Menu size={16} />
        </button>
      </div>
      <div className="sidebar-label">WORKSPACE</div>
      <nav className="side-nav" aria-label="Main navigation">
        <button
          className={`nav-item ${page === 'workspace' ? 'nav-active' : ''}`}
          type="button"
          onClick={() => setPage('workspace')}
          aria-current={page === 'workspace' ? 'page' : undefined}
          title="AI Workspace"
        >
          <BrainCircuit size={17} />
          <span>AI Workspace</span>
          {page === 'workspace' && <i />}
        </button>
        <button
          className={`nav-item ${page === 'settings' ? 'nav-active' : ''}`}
          type="button"
          onClick={() => setPage('settings')}
          aria-current={page === 'settings' ? 'page' : undefined}
          title="Settings"
        >
          <Settings2 size={17} />
          <span>Settings</span>
          {page === 'settings' && <i />}
        </button>
      </nav>
      {!collapsed && (
        <div className="sidebar-future">
          <span className="sidebar-label">MORE MODULES</span>
          <span className="future-module">
            Agent Studio <em>SOON</em>
          </span>
          <span className="future-module">
            Debate Arena <em>SOON</em>
          </span>
          <span className="future-module">
            Project Builder <em>SOON</em>
          </span>
        </div>
      )}
      <div className="sidebar-bottom">
        {!collapsed && (
          <div className={`provider-mini ${providerAvailable ? 'provider-mini-on' : ''}`}>
            <span className="status-dot" />
            <span>{providerAvailable ? 'Provider ready' : 'Setup required'}</span>
          </div>
        )}
        <button
          className="nav-item theme-nav"
          type="button"
          onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
          title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
        >
          {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
          <span>{theme === 'dark' ? 'Light theme' : 'Dark theme'}</span>
        </button>
        <button className="profile-item" type="button" title="Local workspace account">
          <span className="workspace-avatar">P</span>
          {!collapsed && (
            <span className="profile-label">
              <strong>Personal</strong>
              <small>Local workspace</small>
            </span>
          )}
        </button>
      </div>
    </aside>
  );
}

function SetupCard({
  loading,
  hasEnvironmentKey,
  providerError,
  onOpenSettings,
}: {
  loading: boolean;
  hasEnvironmentKey: boolean;
  providerError: string | null;
  onOpenSettings: () => void;
}) {
  return (
    <motion.div className="setup-card" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}>
      <div className="setup-icon">
        <KeyRound size={17} />
      </div>
      <div className="setup-copy">
        <strong>
          {loading
            ? 'Checking Cerebras access…'
            : hasEnvironmentKey
              ? 'Your server key needs attention'
              : 'Connect your Cerebras account'}
        </strong>
        <span>
          {loading
            ? 'Validating the configured provider.'
            : providerError ||
              'Add a session-only API key in Settings, or configure CEREBRAS_API_KEY on the server.'}
        </span>
      </div>
      <button className="setup-button" type="button" onClick={onOpenSettings}>
        Open Settings <ArrowRight size={14} />
      </button>
    </motion.div>
  );
}

function SettingsPage(props: {
  draftKey: string;
  setDraftKey: (key: string) => void;
  showKey: boolean;
  setShowKey: (show: boolean) => void;
  hasSessionKey: boolean;
  sessionUsable: boolean;
  environmentConfigured: boolean;
  environmentUsable: boolean;
  providerLoading: boolean;
  providerError: string | null;
  testingConnection: boolean;
  onTestConnection: () => void;
  onRemoveSessionKey: () => void;
  models: ModelOption[];
  model: string;
  setModel: (model: string) => void;
  maxConcurrency: number;
  setMaxConcurrency: (limit: number) => void;
  maxOutputTokens: number;
  setMaxOutputTokens: (tokens: number) => void;
  theme: 'dark' | 'light';
  setTheme: (theme: 'dark' | 'light') => void;
}) {
  const usable = props.sessionUsable || props.environmentUsable;
  return (
    <section className="settings-page">
      <div className="settings-title-row">
        <div>
          <div className="eyebrow">
            <span className="eyebrow-line" /> PREFERENCES & PROVIDERS
          </div>
          <h1>Settings</h1>
          <p>Configure your Cerebras connection and how the agent team runs.</p>
        </div>
        <div className="settings-protocol">
          <ShieldCheck size={15} /> Keys stay out of storage
        </div>
      </div>

      <div className="settings-grid">
        <section className="settings-card api-settings-card">
          <div className="settings-card-heading">
            <div className="settings-heading-icon">
              <KeyRound size={17} />
            </div>
            <div>
              <h2>API Configuration</h2>
              <p>Bring your own Cerebras key or use a server environment key.</p>
            </div>
            <span
              className={`connection-status ${usable ? 'connection-good' : props.providerLoading ? 'connection-checking' : 'connection-missing'}`}
            >
              <i />
              {usable ? 'Connected' : props.providerLoading ? 'Checking' : 'Not connected'}
            </span>
          </div>

          <div className="credential-source-box">
            <span className="credential-source-icon">
              {usable ? <CheckCircle2 size={15} /> : <CircleAlert size={15} />}
            </span>
            <div>
              <strong>
                {props.hasSessionKey
                  ? 'Session-only key is active'
                  : props.environmentUsable
                    ? 'Server environment key is active'
                    : props.environmentConfigured
                      ? 'Environment key was not validated'
                      : 'No usable credentials configured'}
              </strong>
              <span>
                {props.hasSessionKey
                  ? props.sessionUsable
                    ? 'This session key is held in server memory behind an HttpOnly cookie, expires after 8 hours, and can be removed here.'
                    : 'A session key is stored on the server but needs a successful connection test.'
                  : props.environmentUsable
                    ? 'The server reads this key from its environment. It is never returned to the browser.'
                    : props.environmentConfigured
                      ? 'Test the environment key or enter a session-only key below.'
                      : 'Enter a key below or set CEREBRAS_API_KEY in server/.env.'}
              </span>
            </div>
          </div>

          <label className="field-label" htmlFor="cerebras-key">
            CEREBRAS API KEY <span>OPTIONAL PREFIX NOT REQUIRED</span>
          </label>
          <div className="key-input-wrap">
            <KeyRound size={15} />
            <input
              id="cerebras-key"
              type={props.showKey ? 'text' : 'password'}
              autoComplete="new-password"
              autoCapitalize="none"
              spellCheck={false}
              value={props.draftKey}
              onChange={(event) => props.setDraftKey(event.target.value)}
              onKeyDown={(event) => {
                if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') props.onTestConnection();
              }}
              placeholder={props.hasSessionKey ? 'Enter a replacement key' : 'Paste your Cerebras API key'}
              aria-describedby="key-storage-note"
            />
            <button
              className="key-visibility icon-button"
              type="button"
              onClick={() => props.setShowKey(!props.showKey)}
              aria-label={props.showKey ? 'Hide API key' : 'Show API key'}
            >
              {props.showKey ? <EyeOff size={15} /> : <Eye size={15} />}
            </button>
          </div>
          <p className="field-note" id="key-storage-note">
            Your key is sent only to this server for connection testing and inference. It is not saved in
            browser storage, a database, or logs.
          </p>

          <div className="settings-actions">
            <button
              className="primary-settings-button"
              type="button"
              onClick={props.onTestConnection}
              disabled={
                props.testingConnection ||
                props.providerLoading ||
                (!props.draftKey.trim() && !props.hasSessionKey && !props.environmentConfigured)
              }
            >
              {props.testingConnection ? (
                <>
                  <LoaderCircle size={15} className="spin" /> Testing connection…
                </>
              ) : (
                <>
                  <Activity size={15} /> Test connection
                </>
              )}
            </button>
            {props.hasSessionKey && (
              <button
                className="secondary-settings-button danger-button"
                type="button"
                onClick={props.onRemoveSessionKey}
              >
                Remove session key
              </button>
            )}
            {!props.hasSessionKey && props.draftKey && (
              <button
                className="secondary-settings-button"
                type="button"
                onClick={() => {
                  props.setDraftKey('');
                  props.setShowKey(false);
                }}
              >
                Clear entry
              </button>
            )}
          </div>

          {props.providerError && (
            <div className="connection-message connection-message-error">
              <CircleAlert size={14} />
              <span>{props.providerError}</span>
            </div>
          )}
          {!props.providerError && usable && (
            <div className="connection-message connection-message-good">
              <CheckCircle2 size={14} />
              <span>Connection validated. Model choices below came from the Cerebras API.</span>
            </div>
          )}

          <div className="settings-divider" />
          <div className="settings-field-row">
            <div>
              <label className="field-label" htmlFor="model-select">
                CEREBRAS MODEL
              </label>
              <p className="field-note">Loaded from Cerebras’ authenticated model list.</p>
            </div>
            <select
              id="model-select"
              value={props.model}
              onChange={(event) => props.setModel(event.target.value)}
              disabled={!props.models.length}
            >
              {props.models.length ? (
                props.models.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.id}
                    {entry.ownedBy ? ` · ${entry.ownedBy}` : ''}
                  </option>
                ))
              ) : (
                <option value={props.model}>{props.model} · test connection to load models</option>
              )}
            </select>
          </div>
        </section>

        <section className="settings-card execution-settings-card">
          <div className="settings-card-heading">
            <div className="settings-heading-icon settings-heading-cyan">
              <Settings2 size={17} />
            </div>
            <div>
              <h2>Agent Execution</h2>
              <p>Set request concurrency and completion token ceilings.</p>
            </div>
          </div>
          <div className="settings-field-stack">
            <div className="settings-field-row">
              <div>
                <label className="field-label" htmlFor="concurrency-select">
                  MAX CONCURRENT AGENTS
                </label>
                <p className="field-note">Higher values run independent agents in parallel.</p>
              </div>
              <select
                id="concurrency-select"
                value={props.maxConcurrency}
                onChange={(event) => props.setMaxConcurrency(Number(event.target.value))}
              >
                <option value="1">1 · Sequential</option>
                <option value="2">2 · Balanced</option>
                <option value="3">3 · Faster</option>
                <option value="4">4 · Maximum</option>
              </select>
            </div>
            <div className="settings-field-row">
              <div>
                <label className="field-label" htmlFor="token-budget-select">
                  MAX OUTPUT TOKENS PER AGENT
                </label>
                <p className="field-note">Applied to each Cerebras completion request.</p>
              </div>
              <select
                id="token-budget-select"
                value={props.maxOutputTokens}
                onChange={(event) => props.setMaxOutputTokens(Number(event.target.value))}
              >
                <option value="512">512 tokens</option>
                <option value="1200">1,200 tokens</option>
                <option value="2048">2,048 tokens</option>
                <option value="4096">4,096 tokens</option>
                <option value="8192">8,192 tokens</option>
              </select>
            </div>
            <div className="settings-field-row">
              <div>
                <label className="field-label" htmlFor="theme-select">
                  APPEARANCE
                </label>
                <p className="field-note">Choose a display theme for this tab.</p>
              </div>
              <select
                id="theme-select"
                value={props.theme}
                onChange={(event) => props.setTheme(event.target.value as 'dark' | 'light')}
              >
                <option value="dark">Dark</option>
                <option value="light">Light</option>
              </select>
            </div>
          </div>
          <div className="execution-note">
            <FlaskConical size={14} />
            <span>
              Researcher has no search integration and is instructed not to claim it has searched or cite
              invented sources.
            </span>
          </div>
        </section>
      </div>

      <div className="settings-security-foot">
        <ShieldCheck size={14} />
        <span>
          Session keys stay in per-browser server memory for up to 8 hours and are removed when requested.
          Environment credentials stay server-side.
        </span>
      </div>
    </section>
  );
}

function Workflow({ phase, agents }: { phase: string | null; agents: Record<AgentId, AgentState> }) {
  const steps = [
    { id: 'discovery', title: 'Discover', sub: 'Researcher + Innovator', icon: FlaskConical },
    { id: 'review', title: 'Review', sub: 'Critic + Engineer', icon: ShieldCheck },
    { id: 'strategy', title: 'Plan', sub: 'Strategist', icon: Route },
    { id: 'synthesis', title: 'Synthesize', sub: 'One clear direction', icon: Sparkles },
  ];
  const activeIndex =
    phase === 'complete'
      ? steps.length
      : Math.max(
          0,
          steps.findIndex((step) => step.id === phase),
        );
  const hasError = agentIds.some((id) => agents[id].status === 'error');
  return (
    <div className="workflow" aria-label="Agent workflow">
      <div className="workflow-track" />
      {steps.map((step, index) => {
        const Icon = step.icon;
        const done = phase === 'complete' || index < activeIndex;
        const active = !done && index === activeIndex;
        return (
          <div
            className={`workflow-step ${done ? 'is-done' : ''} ${active ? 'is-active' : ''}`}
            key={step.id}
          >
            <div className="workflow-node">
              <Icon size={16} strokeWidth={1.8} />
              {active && <span className="node-pulse" />}
              {done && (
                <span className="node-check">
                  <Check size={9} />
                </span>
              )}
            </div>
            {index < steps.length - 1 && (
              <div className={`workflow-connector ${done ? 'connector-done' : ''}`}>
                <motion.i
                  animate={active ? { x: ['0%', '100%'] } : { x: '0%' }}
                  transition={
                    active ? { duration: 1.2, repeat: Infinity, ease: 'linear' } : { duration: 0.3 }
                  }
                />
              </div>
            )}
            <div className="workflow-label">
              <strong>{step.title}</strong>
              <span>{step.sub}</span>
            </div>
          </div>
        );
      })}
      {hasError && (
        <div className="workflow-warning">
          <CircleAlert size={13} /> An agent needs attention
        </div>
      )}
    </div>
  );
}

function AgentCard({
  id,
  state,
  index,
  copied,
  onCopy,
}: {
  id: AgentId;
  state: AgentState;
  index: number;
  copied: boolean;
  onCopy: () => void;
}) {
  const meta = agentMeta[id];
  const Icon = meta.icon;
  const active = state.status === 'running';
  const synthesiser = id === 'synthesiser';
  return (
    <motion.article
      className={`agent-card tone-${meta.tone} ${synthesiser ? 'synthesiser-card' : ''} ${active ? 'card-running' : ''} ${state.status === 'error' ? 'card-error' : ''}`}
      initial={{ opacity: 0, y: 13 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: 0.045 * index, duration: 0.35 }}
    >
      <div className="agent-card-head">
        <div className="agent-ident">
          <div className="agent-icon">
            <Icon size={17} strokeWidth={1.8} />
          </div>
          <div>
            <h3>{meta.name}</h3>
            <span className="agent-role">{meta.role}</span>
          </div>
        </div>
        <StatusBadge status={state.status} />
      </div>
      <p className="agent-description">{meta.description}</p>
      <div className="agent-content">
        {state.content ? (
          <ReactMarkdown remarkPlugins={[remarkGfm]}>{state.content}</ReactMarkdown>
        ) : state.error ? (
          <div className="agent-error-message">
            <CircleAlert size={14} /> {state.error}
          </div>
        ) : active ? (
          <div className="thinking-state">
            <span className="typing-dots">
              <i />
              <i />
              <i />
            </span>{' '}
            {synthesiser ? 'Weaving the team’s perspectives together' : 'Thinking through the problem'}
          </div>
        ) : (
          <div className="empty-state">
            <span className="empty-mark">{meta.number}</span>
            <span>Waiting for the team to begin</span>
          </div>
        )}
        {state.content && state.error && (
          <div className="agent-error-message">
            <CircleAlert size={14} /> {state.error}
          </div>
        )}
      </div>
      {state.metrics && <Metrics metrics={state.metrics} />}
      <div className="agent-card-foot">
        <span className="agent-foot-status">
          {state.status === 'complete' ? (
            <>
              <CheckCircle2 size={12} /> Finished
            </>
          ) : state.status === 'running' ? (
            <>
              <span className="tiny-live-dot" /> Generating
            </>
          ) : state.status === 'error' ? (
            <>
              <CircleAlert size={12} /> Needs retry
            </>
          ) : state.status === 'cancelled' ? (
            <>
              <X size={11} /> Cancelled
            </>
          ) : (
            <>
              <span className="queued-dot" /> {state.status === 'idle' ? 'Standby' : 'Queued'}
            </>
          )}
        </span>
        {state.content && (
          <button className="copy-button" type="button" title={`Copy ${meta.name}`} onClick={onCopy}>
            {copied ? <Check size={13} /> : <Copy size={13} />}
            {copied ? 'Copied' : 'Copy'}
          </button>
        )}
      </div>
    </motion.article>
  );
}

function StatusBadge({ status }: { status: AgentStatus }) {
  const label =
    status === 'running'
      ? 'Running'
      : status === 'complete'
        ? 'Complete'
        : status === 'error'
          ? 'Error'
          : status === 'queued'
            ? 'Queued'
            : status === 'cancelled'
              ? 'Cancelled'
              : 'Standby';
  return (
    <span className={`status-badge status-${status}`}>
      {status === 'running' ? (
        <LoaderCircle size={11} className="spin" />
      ) : status === 'complete' ? (
        <CheckCircle2 size={11} />
      ) : status === 'error' ? (
        <CircleAlert size={11} />
      ) : status === 'cancelled' ? (
        <X size={11} />
      ) : (
        <i />
      )}
      {label}
    </span>
  );
}

function Metrics({ metrics }: { metrics: AgentMetrics }) {
  return (
    <div className="metrics-strip">
      <MetricItem
        label="LATENCY"
        value={formatMetric(metrics.latencyMs, ' ms')}
        icon={<Clock3 size={12} />}
      />
      <MetricItem label="TTFT" value={formatMetric(metrics.ttftMs, ' ms')} icon={<Activity size={12} />} />
      <MetricItem
        label="INPUT TOKENS"
        value={formatMetric(metrics.inputTokens)}
        icon={<ArrowDownToLine size={12} />}
      />
      <MetricItem
        label="OUTPUT TOKENS"
        value={formatMetric(metrics.outputTokens)}
        icon={<ArrowRight size={12} />}
      />
      <MetricItem
        label="TOKENS / SEC"
        value={formatMetric(metrics.tokensPerSecond)}
        icon={<Zap size={12} />}
      />
    </div>
  );
}

function RunAnalytics({
  summary,
  tokens,
  phaseDurations,
}: {
  summary: RunSummary;
  tokens: { input: number | null; output: number | null };
  phaseDurations: Record<string, { durationMs: number; mode: 'parallel' | 'sequential' }>;
}) {
  return (
    <motion.section className="run-analytics" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}>
      <div className="analytics-heading">
        <div>
          <div className="section-kicker">
            <span>
              <Activity size={10} />
            </span>{' '}
            MEASURED RUN
          </div>
          <h3>Execution summary</h3>
        </div>
        <span className="analytics-total">
          <Clock3 size={13} /> {formatMetric(summary.totalResponseMs, ' ms')} total
        </span>
      </div>
      <div className="analytics-grid">
        <AnalyticsItem
          label="AGENT REQUESTS"
          value={`${summary.succeededAgents} succeeded · ${summary.failedAgents} failed`}
        />
        <AnalyticsItem label="INPUT TOKENS" value={formatMetric(tokens.input)} />
        <AnalyticsItem label="OUTPUT TOKENS" value={formatMetric(tokens.output)} />
        <AnalyticsItem
          label="PARALLEL STAGE TIME"
          value={summary.parallelStageMs ? formatMetric(summary.parallelStageMs, ' ms') : '—'}
          detail={
            phaseDurations.discovery?.mode === 'sequential'
              ? 'Concurrency set to 1'
              : 'Measured stage wall time'
          }
        />
        <AnalyticsItem
          label="SEQUENTIAL STAGE TIME"
          value={formatMetric(summary.sequentialStageMs, ' ms')}
          detail="Measured after dependencies"
        />
      </div>
    </motion.section>
  );
}

function AnalyticsItem({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return (
    <div className="analytics-item">
      <span>{label}</span>
      <strong>{value}</strong>
      {detail && <small>{detail}</small>}
    </div>
  );
}

function MetricItem({ label, value, icon }: { label: string; value: string; icon: ReactNode }) {
  return (
    <div className="metric-item">
      <div className="metric-label">
        {icon}
        {label}
      </div>
      <div className="metric-value">{value}</div>
    </div>
  );
}

export default App;
