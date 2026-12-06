# ThinkTank AI Development Progress

Updated: 2026-12-06

## Phase 1 — API configuration and BYOK

- [x] Keep server-side `CEREBRAS_API_KEY` support as a fallback.
- [x] Add Settings → API Configuration with masked input, reveal control, replacement, removal, and connection test.
- [x] Validate key format and verify credentials with Cerebras' authenticated models endpoint.
- [x] Load selectable model IDs from the API response.
- [x] Keep user-provided keys in server memory per random HttpOnly browser session; no credential persistence or cross-session lookup.
- [x] Start with no key and show a setup prompt in the workspace.
- [x] Keep `.env` files out of Git. No database or browser storage is used.

## Phase 2 — Six-agent engine

- [x] Add distinct prompts and streamed panels for Researcher, Innovator, Critic, Engineer, Strategist, and Synthesiser.
- [x] Run Researcher + Innovator in parallel; run Critic + Engineer in parallel after their inputs; then run Strategist and Synthesiser sequentially with their dependencies.
- [x] Add a 1–4 concurrency limit, per-request output-token budget, SDK timeout, cancellation, retry by rerunning the workflow, and safe provider errors.
- [x] Measure real per-agent latency and TTFT; use Cerebras usage/timing fields for tokens and throughput only when returned.
- [x] Track successful/failed agents and measured parallel/sequential stage durations for each run.
- [x] Prevent Researcher prompts from claiming web access or inventing citations.

## Verification

- [x] `npm run format`
- [x] `npm run lint`
- [x] `npm test` — seven functional tests passed with a mocked Cerebras client.
- [x] `npm run build` — backend TypeScript, frontend TypeScript, and Vite production build passed.
- [x] Tests cover missing/invalid keys, environment fallback, request-scoped key changes, available models, six-agent dependencies, parallel/sequential limits, cancellation, and rate-limit failures.
- [ ] Live Cerebras inference with a real API key. The server environment key is checked at startup; the local credential value is not printed or committed.

## Next phases

- [ ] Dashboard and the additional modules: Agent Studio, Debate Arena, Project Builder, Code Analysis, Session History, Performance Analytics, and Export Centre.
- [ ] Persistent non-sensitive session/configuration storage. The MVP currently keeps runs and preferences in memory; credential persistence remains disabled.
- [ ] Public deployment hardening, including user authentication/authorization, per-user rate limiting, and deployment-specific CORS/CSRF controls.
- [ ] Code-block syntax highlighting and additional interface refinements.
