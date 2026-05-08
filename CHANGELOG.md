# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] — 2026-05-09

Initial public release.

### Added
- WebSocket gateway for Anthropic Claude with bearer-token auth
- SQLite persistence for sessions, messages, cron jobs, and run history
- Agentic loop with multi-round tool use (`max 10 rounds`)
- 13 built-in tools: `ssh_exec`, `check_all_servers`, `read_remote_file`, `read_file`, `list_directory`, `grep_codebase`, `http_check`, `check_services`, `telegram_send`, `fetch_url`, `supabase_query`, `supabase_update`, `fetch_news_sources`
- Cron scheduler (Europe/Berlin timezone) with persisted job history
- HTTP `/health` endpoint
- Externalised registries: `agents.json` and `servers.json` are loaded from disk if present, otherwise the in-repo `examples/*.example.json` are used
- Smoke test (`npm test`)

### Security
- Tools that need credentials (`telegram_*`, `supabase_*`) return a clear `{ ok: false, error }` when the corresponding env vars are missing — no silent fallbacks, no hard-coded defaults
- Server fails fast on missing `ANTHROPIC_API_KEY`
- Demo-mode warning when `AGENT_HUB_TOKEN` is not set

### Known limitations
- No WebSocket `Origin` check — terminate behind a reverse proxy or add the check in `wss.on('connection')`
- No global rate-limit
- No TLS in the server itself — use a reverse proxy
- `@anthropic-ai/sdk` pinned at `^0.39.0`; SDK bump targeted for v0.2

[0.1.0]: https://github.com/<your-user>/agent-hub/releases/tag/v0.1.0
