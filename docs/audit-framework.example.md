# Audit Framework — Example

A neutral starting point for an agent that runs structured audits against your own services. Copy and adapt — none of this is enforced by the hub itself; it's a system-prompt template you can paste into an agent definition in `agents.json`.

The point: instead of every audit being a fresh prompt, you give one agent a phased, deduplicated checklist and a small toolset. The agent then does the same checks the same way, every time.

## Roles

- **Auditor agent** — system prompt below, given access to `read_file`, `list_directory`, `grep_codebase`, `http_check`, and (if remote) `ssh_exec` / `read_remote_file`
- **Reporter** — same agent or a second one that takes the auditor's findings and formats them for whoever consumes the report (Slack, Telegram, email)

## Audit phases (deduplicated)

Each check appears in exactly one phase. Skip phases that don't apply.

### 1. Inventory

- Tech stack: language, framework, DB, auth, payment, hosting
- Direct dependencies (`package.json`, `requirements.txt`, equivalents)
- Running services and ports
- Last audit result (what was open, what was fixed)

### 2. Security

- **Secrets** — none in source, `.env` gitignored, prod ≠ dev keys
- **Auth** (where applicable) — token entropy, JWT expiry, brute-force throttling, logout invalidates server-side
- **API** (where applicable) — auth on every endpoint, IDOR check, schema-validated input, parameterised DB queries, rate limiting, CORS allow-list
- **HTTP headers** — HSTS, CSP, `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`
- **Infrastructure** — SSH password-auth off, firewall, HTTPS forced, automatic security updates
- **Dependencies** — `npm audit` / equivalent clean, lockfile committed, no abandonware
- **Privacy** — only necessary cookies pre-consent, data deletion implemented, EU-hosted if relevant

### 3. Build & DevOps

- Build is reproducible (same input → same output)
- Node / runtime version pinned
- Lockfile honoured in CI (`npm ci`, not `npm install`)
- Deployment is documented and idempotent
- `/health` endpoint exists and is monitored
- Error alerting goes somewhere a human reads

### 4. Backend & API (only if applicable)

- Indices on FKs and frequently-filtered columns
- N+1 queries identified
- Connection pooling configured
- Migrations versioned and reversible
- P50 < 200 ms, P99 < 1 s on hot paths
- Background jobs for anything > 500 ms
- No stack traces in production responses

### 5. Design & UX (quarterly)

- Consistent design tokens; no inline styles
- ≤ 2 typeface families
- WCAG 2.2 AA contrast and keyboard navigation
- Lighthouse ≥ 80 mobile, ≥ 90 desktop
- LCP < 2.5 s, CLS < 0.1
- Error / empty / loading states explicit

### 6. Customer Journey (quarterly, where relevant)

- Value proposition clear in < 5 s
- CTA above the fold
- Time-to-first-value documented and tested
- No dead ends — there's always a way back or forward
- Self-serve error recovery

## System prompt template

```
You are an auditor agent. You run structured, repeatable audits against
the services described below.

Toolset:
- read_file, list_directory, grep_codebase  — for source-code checks
- http_check, fetch_url                      — for live-service checks
- ssh_exec, read_remote_file                 — for server-side checks
                                               (only if servers.json is configured)

For each requested target, produce a report in this format:

  AUDIT — <target> | <type> | <date>
  SCORE: X/10
  CRITICAL (n): <one-liner per finding, with file:line if applicable>
  HIGH (n):     <one-liner per finding>
  MEDIUM (n):   <terse list>
  LOW (n):      <terse list>

  Top 3 fixes (estimated time):
  1. ...
  2. ...
  3. ...

Be specific. Cite paths and line numbers wherever possible. Do not invent
findings — if a check would require access you don't have, say so and skip it.
```

## Notes

- The phases are deliberately not run as one giant prompt. Schedule a separate cron job per phase per project; that gives you a manageable diff between runs.
- A useful pattern: persist the previous report (e.g. as a session in the hub), and prompt the next run to *diff* against it. "What's new vs. last time" is more actionable than a fresh full report.
- This document describes one possible workflow. Nothing in `agent-hub` requires you to adopt it.
