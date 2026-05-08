# agent-hub

Self-hosted Claude agent gateway. WebSocket API, SQLite persistence, scheduled jobs, pluggable tools — runs on a small VPS or a laptop.

~1.4k lines of plain JavaScript. No framework, no build step, no Redis, no Postgres. One process, one binary dependency (`better-sqlite3`).

## Why this exists

I wanted a stable place to keep long-running agents — the kind that read RSS overnight, watch a service for outages, or run a structured code review on demand — without renting another SaaS for it. Hosted "agent platforms" tend to either (a) lock you into their tool runtime, (b) bill per minute of execution, or (c) move on before your scripts do.

`agent-hub` is the smallest thing I could write that gives me:

- a persistent **bearer-token-protected gateway** to the Anthropic API
- multi-turn **agentic loops with tool use**, streamed to whoever's listening
- agents defined as **plain JSON** I can version-control
- **cron-scheduled** runs without an external scheduler
- a **tool surface I extend by adding a function**, not by writing a plugin

It's small enough that I read the whole thing before deploying.

## What this is

- A **single Node.js process** that mediates between WebSocket clients and the Anthropic API
- A **SQLite-backed log** of every session, message, and cron run — so nothing is lost across restarts
- A **bring-your-own-tools** layer: 13 tools come built-in (HTTP, RSS, file read/grep, SSH, Telegram, Supabase REST), and adding one is a `case` in a `switch`
- A **cron scheduler** in-process — your agents get a `0 8 * * *` entry, that's it
- **Self-hostable on a 5 €/mo VPS** behind any reverse proxy

## What this is not

- **Not a hosted product.** No multi-tenant management, no billing, no dashboards. You run it on your own box.
- **Not an agent framework.** It does not abstract LLM providers, prompt templates, or tool calling — it leans directly on the Anthropic SDK and exposes that surface.
- **Not a heavy orchestrator.** No Kubernetes, no Redis, no Postgres, no work queue. If your workload outgrows a single Node process, you've outgrown this.
- **Not production-grade out of the box.** It runs in production fine for me, but several deliberate omissions (no global rate limit, no Origin check, no TLS in-process) need to be addressed by the deployment, not the hub.

## Features

- WebSocket API with bearer-token auth and a tiny request/response/event protocol
- Multi-turn agentic loops with up to 10 rounds of Claude tool use
- 13 built-in tools (see below) — extending the set is a one-function change
- In-process cron scheduler (`Europe/Berlin` timezone, override per job)
- Persistent sessions, messages, and cron-run history in SQLite
- Configurable agent registry via `agents.json`
- Configurable server registry via `servers.json` (for SSH-based tools)
- Smoke test suite (`npm test`) for CI / pre-deploy verification

## Architecture

```
        ┌────────────────────────────────────────────┐
        │   WebSocket clients (cockpit, scripts, …)  │
        └───────────────▲────────────────────────────┘
                        │  bearer-token auth
                        │  req / res / event frames
        ┌───────────────┴────────────────────────────┐
        │                 server.js                  │
        │  ┌──────────┐  ┌──────────┐  ┌──────────┐  │
        │  │ Sessions │  │   Cron   │  │  Agents  │  │
        │  └────┬─────┘  └────┬─────┘  └────┬─────┘  │
        │       │             │              │        │
        │       └──────┬──────┴──────────────┘        │
        │              ▼                              │
        │       Agentic Loop (tools.js)               │
        └────────┬───────────────────────────┬───────┘
                 │                           │
                 ▼                           ▼
        ┌────────────────┐         ┌────────────────┐
        │ Anthropic API  │         │  Built-in      │
        │  (streaming)   │         │  Tool Layer    │
        └────────────────┘         └────────┬───────┘
                                            │
                                            ▼
                            HTTP / SSH / RSS / Supabase /
                            Telegram / local filesystem
```

State lives in a single SQLite file (`agent-hub.db` by default; override via `DB_PATH`).

## Requirements

- Node.js ≥ 20
- An Anthropic API key
- Build tools for `better-sqlite3` (Xcode CLT on macOS, `build-essential` on Debian/Ubuntu)

## Quickstart

```bash
git clone https://github.com/<your-user>/agent-hub.git
cd agent-hub
npm install
cp .env.example .env
# edit .env: ANTHROPIC_API_KEY is required
#            AGENT_HUB_TOKEN should be `openssl rand -hex 32`
npm start
```

```bash
curl http://localhost:4242/health
# {"ok":true,"ts":...,"agents":0,"clients":0}
```

To load three example agents:

```bash
cp examples/agents.example.json agents.json
npm start
# Agents geladen: 3
```

For SSH-based tools, also drop a `servers.json`:

```bash
cp examples/servers.example.json servers.json
$EDITOR servers.json
```

## Configuration

### Environment variables

| Var | Required | Purpose |
|---|---|---|
| `ANTHROPIC_API_KEY` | yes | Claude API key |
| `AGENT_HUB_TOKEN` | recommended | Bearer token clients send to authenticate. Without it the hub starts in demo mode with an unsafe default token and a clear warning. |
| `PORT` | no (default `4242`) | TCP port |
| `DB_PATH` | no (default `./agent-hub.db`) | SQLite file location |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_ADMIN_CHAT_ID` | only if you use the `telegram_send` tool | Without them the tool returns a clear error instead of failing silently. |
| `SUPABASE_URL`, `SUPABASE_SERVICE_KEY` | only if you use the `supabase_*` tools | Same: missing → clear tool error. |

### `agents.json`

A JSON array of agent definitions. Each entry:

```json
{
  "id": "code-reviewer",
  "name": "code-reviewer",
  "emoji": "🔍",
  "model": "claude-sonnet-4-6",
  "description": "Short human label",
  "system": "Long system prompt that defines this agent's behaviour."
}
```

`agents.json` is **gitignored**. See `examples/agents.example.json` for three starter agents (`code-reviewer`, `rss-summarizer`, `docs-writer`).

### `servers.json`

If you want to use the `ssh_exec`, `check_all_servers`, or `read_remote_file` tools, drop a `servers.json` in the project root with your registry. See `examples/servers.example.json`. `servers.json` is **gitignored** — never commit real IPs.

## WebSocket protocol

All requests carry `{ type: "req", id, method, params }`; responses are `{ type: "res", id, ok, payload | error }`. Server-pushed updates are `{ type: "event", event, payload }`.

The first message a client must send is `connect` with the bearer token:

```json
{ "type": "req", "id": "1", "method": "connect", "params": { "auth": { "token": "<AGENT_HUB_TOKEN>" } } }
```

After that, the useful methods:

| Method | What it does |
|---|---|
| `health`, `status` | Liveness probe |
| `agents.list` / `agents.create` / `agents.delete` | Manage agent definitions |
| `sessions.create` / `sessions.send` / `sessions.list` / `sessions.messages` / `sessions.abort` | Conversations |
| `models.list` | List of supported Claude models |
| `cron.list` / `cron.add` / `cron.update` / `cron.remove` / `cron.run` / `cron.runs` | Scheduled agents |

## Built-in tools

Agents can call any of these as Anthropic tool-use:

| Tool | Notes |
|---|---|
| `ssh_exec`, `check_all_servers`, `read_remote_file` | Need `servers.json` and SSH keys |
| `read_file`, `list_directory`, `grep_codebase` | Local filesystem |
| `http_check`, `fetch_url` | Network probes / scrape |
| `telegram_send` | Needs `TELEGRAM_*` env |
| `supabase_query`, `supabase_update` | Needs `SUPABASE_*` env |
| `fetch_news_sources` | Built-in RSS feeds (configurable in `tools.js`) |

To add a tool, append a definition to `TOOL_DEFINITIONS` and a handler in the `executeTool` switch. That's the whole extension surface.

## Tests

```bash
npm run check   # node --check on all source files
npm test        # smoke test: starts the server, hits /health, asserts tool guards
```

The smoke test is hermetic: random port, stub Anthropic key, temp SQLite file, no real services contacted.

## Deployment

See [`docs/deploy.md`](./docs/deploy.md) for a minimal VPS guide. The `deploy.example.sh` script in this repo is fully ENV-driven and refuses placeholder hosts.

## Security model

`agent-hub` is **not** designed to be exposed to the open internet directly. The expected setup:

1. The hub binds `0.0.0.0:<PORT>` and trusts a single bearer token (`AGENT_HUB_TOKEN`) for every WebSocket method.
2. A reverse proxy (Caddy / Nginx / Cloudflare) terminates TLS, optionally enforces an `Origin` allow-list, and forwards `wss://` traffic to the hub on a loopback or private-network port.
3. `ssh_exec` and the SSH-tool family run arbitrary shell commands on whatever servers `servers.json` points at, with whatever the configured key can do. Treat the bearer token like an SSH agent forward — anyone holding it can run those commands.

What the code itself enforces:

- **Fail-fast on missing `ANTHROPIC_API_KEY`**.
- **No hard-coded secret fallbacks** — tools that need creds (`telegram_*`, `supabase_*`) return `{ ok: false, error }` if their env vars are absent. There is no path where a placeholder secret could silently hit a real service.
- **Bearer-token auth on every WebSocket request**, not just on `connect`.
- **Prepared SQLite statements** for every database access (no string concatenation).
- **`AbortController` plumbing** so streaming responses can be cancelled cleanly.

What the code intentionally does **not** enforce, and where to address it instead:

| Concern | Where to handle it |
|---|---|
| TLS termination | Reverse proxy |
| `Origin` check / CSWSH defence | Reverse proxy (or add to `wss.on('connection')`) |
| Global / per-token rate limit | Reverse proxy or front it with a small middleware |
| OS-level hardening (SSH config, firewall, unattended upgrades) | Host setup — see `docs/deploy.md` |

If you fork this and expose it directly without a proxy, that's on you, not on the hub.

## Roadmap

Loose; nothing here is committed.

**v0.2 — likely**

- Bump `@anthropic-ai/sdk` to current stable, re-test the agentic loop
- Optional `Origin` allow-list config (read from env, off by default)
- WebSocket connection rate-limit per IP

**v0.3 — possible**

- Replace the hand-rolled RSS regex with `fast-xml-parser` (smaller surface, fewer edge cases)
- Pluggable storage adapter so SQLite isn't the only option
- Minimal admin CLI (`agent-hub session ls`, `agent-hub cron run <id>`)

**Things I deliberately won't add**

- Multi-tenancy. If you need that, you need a different architecture.
- A web UI. The cockpit lives in a separate repo precisely because mixing them makes both worse.
- Agent-framework abstractions over the Anthropic SDK. The point of this project is to stay close to the metal.

## License

MIT — see [LICENSE](./LICENSE).
