# ThinkTank AI

ThinkTank AI is a responsive multi-agent workspace backed by Cerebras Inference. It supports the existing server environment key and session-only Bring Your Own Key credentials.

[Open the live demo](https://thinktank-ai.onrender.com)

## Features

- Six specialised streamed agents: Researcher, Innovator, Critic, Engineer, Strategist, and Synthesiser.
- Parallel research/ideation and parallel critique/engineering, followed by a dependent strategy and final synthesis.
- Live agent status, measured TTFT/latency/token throughput when returned by Cerebras, run analytics, copy, retry, cancel, reset, and Markdown export.
- Session-only Cerebras key setup, connection testing, key replacement/removal, and model selection from the authenticated Cerebras model list.
- Responsive workspace with dark/light themes and accessible reduced-motion support.

## Technology stack

React, Vite, TypeScript, Tailwind CSS, Node.js, Express, the official Cerebras Node SDK, Lucide React, and Framer Motion.

## Run locally

1. Install Node.js 22 or later.
2. Install dependencies with `npm install`.
3. Copy `.env.example` to `server/.env` if you want to use a server key.
4. Add your key to `server/.env`:

   ```env
   CEREBRAS_API_KEY=your_cerebras_api_key_here
   CEREBRAS_MODEL=gpt-oss-120b
   PORT=8787
   ```

5. Start the app with `npm run dev`.
6. Open the Vite URL printed in the terminal, usually `http://localhost:5173`.

Get a key from [Cerebras Cloud](https://cloud.cerebras.ai/). If you leave `CEREBRAS_API_KEY` empty, the app still starts and presents a setup screen. You can enter a key under **Settings → API Configuration** without changing source code or rebuilding.

## Deploy on Render

[Deploy to Render](https://render.com/deploy?repo=https%3A%2F%2Fgithub.com%2Fprachidiaries526-maker%2FThinkTank-AI)

1. In Render, create a Blueprint from this repository’s `main` branch. Render reads [render.yaml](./render.yaml) and provisions a single web service on the free plan.
2. Leave `CEREBRAS_API_KEY` unset for a public demo. Visitors can enter their own key in **Settings → API Configuration**, select **Test Connection**, then start an analysis. If you set a server key in the Render dashboard, anyone who can reach the service can use its quota. You can also set `CEREBRAS_MODEL` there to change the default.
3. Open the service’s HTTPS URL after the deploy succeeds. Render checks `/healthz` without calling Cerebras. Use the service URL as the live demo link.

Render installs the build dependencies and runs `npm run build`. At runtime, `npm start` serves the React app and streaming API on the same origin using Render’s `PORT`. BYOK uses a Secure, HttpOnly cookie on HTTPS and keeps the key in server memory. A restart or redeploy clears the key, and the free service can take time to wake up after inactivity.

To preview the production build locally, run `npm ci --include=dev`, `npm run build`, then `npm start`. Open `http://localhost:8787`, or use the port from your environment. Stop the development API first if it is using the same port.

## API keys and privacy

- A session key takes precedence over `CEREBRAS_API_KEY` and is kept in server memory for up to eight hours behind a random HttpOnly, SameSite=Strict session cookie.
- The browser sends a newly entered key to the local Express API in the `X-Cerebras-API-Key` header for connection testing. The key is never put in a URL or request body. After validation, inference requests use the server-side session credential.
- The server uses a request-scoped Cerebras client. It keeps user keys only in session memory and does not log request headers or provider errors.
- Cerebras SDK `DEBUG=true` request logging is disabled by the server because SDK debug logs include authorization headers.
- Environment credentials are read on the server and are never returned to the browser.
- No credential, session, agent configuration, or preference is written to browser storage or a database. Use Settings to remove a session key before expiry.
- `.env` files are excluded from Git. The app has no account system or cross-user credential store.

The API Configuration page tests the selected credential against Cerebras and loads model IDs from the authenticated [Cerebras Models API](https://inference-docs.cerebras.ai/api-reference/models/list-models). The model can then be changed in Settings. `gpt-oss-120b` is the server default when `CEREBRAS_MODEL` is unset.

## Agent workflow

1. **Researcher** and **Innovator** run in parallel.
2. **Critic** and **Engineer** receive both initial outputs and run in parallel.
3. **Strategist** receives the first four outputs and produces an ordered plan.
4. **Synthesiser** receives all previous outputs and creates the final answer.

The Settings page controls maximum concurrency (1–4) and the per-request output-token ceiling (128–8,192). A run can be cancelled; closing its stream aborts active Cerebras streams. Each agent streams to its own panel and can report real API latency, TTFT, token usage, and output throughput when the Cerebras response includes those measurements.

The Researcher has no web search tool and is instructed not to claim that it searched, verified live facts, or found sources. Markdown is rendered without enabling raw HTML.

## Checks

```sh
npm run format
npm run format:check
npm run lint
npm test
npm run build
```

Tests use mocked Cerebras responses and do not require an API key. A real inference run does require a valid key. The API validates prompt length, token budgets, concurrency, model IDs, and credential format; it also maps authentication, billing, quota, rate-limit, timeout, and provider errors to safe messages.

See [DEVELOPMENT_PROGRESS.md](./DEVELOPMENT_PROGRESS.md) for completed and pending work.
