/**
 * Agent Hub — Self-hosted Claude Agent Gateway
 * Direct Anthropic SDK calls. WebSocket protocol with bearer-token auth.
 *
 * Port: 4242 (override with PORT env)
 * Auth: Bearer token via AGENT_HUB_TOKEN env
 */

import Anthropic from '@anthropic-ai/sdk';
import Database from 'better-sqlite3';
import express from 'express';
import cron from 'node-cron';
import { createServer } from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import { randomUUID } from 'crypto';
import { readFileSync, existsSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { TOOL_DEFINITIONS, executeTool } from './tools.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

// ─── CONFIG ──────────────────────────────────────────────────────────────────

const PORT    = parseInt(process.env.PORT || '4242');
const API_KEY = process.env.ANTHROPIC_API_KEY || '';

if (!API_KEY) {
  console.error('❌  ANTHROPIC_API_KEY nicht gesetzt — siehe .env.example');
  process.exit(1);
}

let AUTH_TOKEN = process.env.AGENT_HUB_TOKEN;
if (!AUTH_TOKEN) {
  console.warn('⚠️  AGENT_HUB_TOKEN nicht gesetzt — Demo-Modus, NICHT productionfähig.');
  console.warn('    In .env setzen: openssl rand -hex 32');
  AUTH_TOKEN = 'demo-only-do-not-use-in-production';
}

// Optionale Service-ENVs (Telegram, Supabase) werden in tools.js geprüft.
// Wenn sie fehlen, schlagen die jeweiligen Tools mit klarer Fehlermeldung fehl —
// der Server läuft trotzdem.

// ─── ANTHROPIC ───────────────────────────────────────────────────────────────

const anthropic = new Anthropic({ apiKey: API_KEY });

// ─── DATABASE ────────────────────────────────────────────────────────────────

const db = new Database(process.env.DB_PATH || join(__dirname, 'agent-hub.db'));

db.exec(`
  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    key TEXT UNIQUE NOT NULL,
    label TEXT,
    agent_id TEXT,
    created_at INTEGER DEFAULT (unixepoch()),
    last_activity INTEGER DEFAULT (unixepoch()),
    active INTEGER DEFAULT 0,
    message_count INTEGER DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    session_key TEXT NOT NULL,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    ts INTEGER DEFAULT (unixepoch()),
    FOREIGN KEY (session_key) REFERENCES sessions(key)
  );

  CREATE TABLE IF NOT EXISTS cron_jobs (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    expr TEXT NOT NULL,
    message TEXT,
    agent_id TEXT,
    model TEXT DEFAULT 'claude-sonnet-4-6',
    enabled INTEGER DEFAULT 1,
    created_at INTEGER DEFAULT (unixepoch()),
    last_run INTEGER,
    next_run INTEGER,
    run_count INTEGER DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS cron_runs (
    id TEXT PRIMARY KEY,
    cron_id TEXT NOT NULL,
    started_at INTEGER,
    finished_at INTEGER,
    ok INTEGER,
    output TEXT,
    FOREIGN KEY (cron_id) REFERENCES cron_jobs(id)
  );
`);

// Prepared statements
const stmt = {
  sessionCreate:  db.prepare('INSERT INTO sessions (id, key, label, agent_id) VALUES (?, ?, ?, ?)'),
  sessionGet:     db.prepare('SELECT * FROM sessions WHERE key = ?'),
  sessionList:    db.prepare('SELECT * FROM sessions ORDER BY last_activity DESC LIMIT ?'),
  sessionUpdate:  db.prepare('UPDATE sessions SET last_activity = unixepoch(), message_count = message_count + 1 WHERE key = ?'),
  sessionSetActive: db.prepare('UPDATE sessions SET active = ? WHERE key = ?'),

  msgInsert:      db.prepare('INSERT INTO messages (id, session_key, role, content) VALUES (?, ?, ?, ?)'),
  msgList:        db.prepare('SELECT * FROM messages WHERE session_key = ? ORDER BY ts ASC LIMIT ?'),

  cronList:       db.prepare('SELECT * FROM cron_jobs ORDER BY created_at DESC'),
  cronGet:        db.prepare('SELECT * FROM cron_jobs WHERE id = ?'),
  cronInsert:     db.prepare('INSERT INTO cron_jobs (id, name, expr, message, agent_id, model) VALUES (?, ?, ?, ?, ?, ?)'),
  cronUpdate:     db.prepare('UPDATE cron_jobs SET enabled = ?, last_run = ?, next_run = ?, run_count = run_count + 1 WHERE id = ?'),
  cronPatch:      db.prepare('UPDATE cron_jobs SET name = COALESCE(?, name), expr = COALESCE(?, expr), enabled = COALESCE(?, enabled) WHERE id = ?'),
  cronDelete:     db.prepare('DELETE FROM cron_jobs WHERE id = ?'),
  cronRunInsert:  db.prepare('INSERT INTO cron_runs (id, cron_id, started_at, ok, output) VALUES (?, ?, unixepoch(), ?, ?)'),
};

// ─── AGENTS ──────────────────────────────────────────────────────────────────

let AGENTS = [];
const agentsFile = join(__dirname, 'agents.json');
if (existsSync(agentsFile)) {
  try { AGENTS = JSON.parse(readFileSync(agentsFile, 'utf8')); }
  catch(e) { console.error('agents.json Lesefehler:', e.message); }
}

function getAgent(id) {
  return AGENTS.find(a => a.id === id) || null;
}

// ─── ACTIVE SESSIONS (in-memory für Streaming) ───────────────────────────────

const activeSessions = new Map(); // key → { abortController }

// ─── CRON MANAGER ────────────────────────────────────────────────────────────

const cronHandles = new Map(); // cronId → node-cron handle

function scheduleCron(job) {
  if (cronHandles.has(job.id)) {
    cronHandles.get(job.id).stop();
    cronHandles.delete(job.id);
  }
  if (!job.enabled) return;

  try {
    const handle = cron.schedule(job.expr, async () => {
      console.log(`[CRON] ${job.name} wird ausgeführt...`);
      await runCronJob(job);
    }, { timezone: 'Europe/Berlin' });

    cronHandles.set(job.id, handle);
    console.log(`[CRON] ${job.name} geplant: ${job.expr}`);
  } catch(e) {
    console.error(`[CRON] Ungültiger Ausdruck für ${job.name}: ${e.message}`);
  }
}

async function runCronJob(job) {
  const runId = randomUUID();
  const sessionKey = `cron:${job.id}:${Date.now()}`;

  // Session anlegen
  const sessionId = randomUUID();
  try {
    stmt.sessionCreate.run(sessionId, sessionKey, `[CRON] ${job.name}`, job.agent_id || null);
  } catch(e) { /* ignore duplicate */ }

  const agent = job.agent_id ? getAgent(job.agent_id) : null;
  const model = job.model || agent?.model || 'claude-sonnet-4-6';
  const system = agent?.system || 'Du bist ein hilfreicher Agent.';

  let output = '';
  let ok = true;

  try {
    const msgs = [{ role: 'user', content: job.message || 'Führe deine Aufgabe aus.' }];
    stmt.msgInsert.run(randomUUID(), sessionKey, 'user', job.message || '');

    const abortController = new AbortController();
    await agenticLoop(sessionKey, model, system, msgs, abortController);
    output = stmt.msgList.all(sessionKey, 1).map(m => m.content).join('') || 'Fertig.';

  } catch(e) {
    output = `Fehler: ${e.message}`;
    ok = false;
    console.error(`[CRON] ${job.name} Fehler:`, e.message);
  }

  stmt.cronUpdate.run(job.enabled, Math.floor(Date.now()/1000), null, job.id);
  stmt.cronRunInsert.run(runId, job.id, ok ? 1 : 0, output.slice(0, 2000));

  broadcast({ type: 'event', event: 'cron.finished', payload: { cronId: job.id, name: job.name, ok, output: output.slice(0, 500) } });
}

// Alle gespeicherten Crons beim Start laden
function loadCrons() {
  const jobs = stmt.cronList.all();
  for (const job of jobs) {
    if (job.enabled) scheduleCron(job);
  }
  console.log(`[CRON] ${jobs.filter(j => j.enabled).length} aktive Jobs geladen`);
}

// ─── WEBSOCKET SERVER ─────────────────────────────────────────────────────────

const app = express();
const httpServer = createServer(app);
const wss = new WebSocketServer({ server: httpServer });

const clients = new Set(); // alle verbundenen, authentifizierten Clients

function broadcast(frame) {
  const data = JSON.stringify(frame);
  for (const ws of clients) {
    if (ws.readyState === WebSocket.OPEN) ws.send(data);
  }
}

function send(ws, frame) {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(frame));
}

function res(ws, id, payload) {
  send(ws, { type: 'res', id, ok: true, payload });
}

function err(ws, id, code, message) {
  send(ws, { type: 'res', id, ok: false, error: { code, message } });
}

wss.on('connection', (ws, req) => {
  console.log(`[WS] Neue Verbindung von ${req.socket.remoteAddress}`);
  ws.authenticated = false;

  // Sende Challenge
  const nonce = randomUUID();
  ws._nonce = nonce;
  send(ws, { type: 'event', event: 'connect.challenge', payload: { nonce, ts: Math.floor(Date.now()/1000) } });

  ws.on('message', async (data) => {
    let frame;
    try { frame = JSON.parse(data); }
    catch(e) { return; }

    const { type, id, method, params } = frame;
    if (type !== 'req') return;

    // ── AUTH ──
    if (method === 'connect') {
      const token = params?.auth?.token;
      if (token !== AUTH_TOKEN) {
        err(ws, id, 'AUTH_FAILED', 'Ungültiger Token');
        ws.close();
        return;
      }
      ws.authenticated = true;
      clients.add(ws);
      res(ws, id, {
        type: 'hello-ok',
        protocol: 1,
        policy: { scopes: ['operator.read', 'operator.write', 'operator.admin'] }
      });
      console.log(`[WS] Client authentifiziert: ${params?.clientInfo?.name || 'unbekannt'}`);
      return;
    }

    if (!ws.authenticated) {
      err(ws, id, 'NOT_AUTH', 'Nicht authentifiziert');
      return;
    }

    // ── METHODS ──
    try {
      await handleMethod(ws, id, method, params || {});
    } catch(e) {
      console.error(`[WS] ${method} Fehler:`, e.message);
      err(ws, id, 'INTERNAL', e.message);
    }
  });

  ws.on('close', () => {
    clients.delete(ws);
    console.log('[WS] Client getrennt');
  });

  ws.on('error', (e) => {
    console.error('[WS] Fehler:', e.message);
  });
});

// ─── METHOD HANDLER ───────────────────────────────────────────────────────────

async function handleMethod(ws, id, method, params) {
  switch(method) {

    // ── HEALTH ──
    case 'health':
    case 'status': {
      res(ws, id, {
        ok: true,
        ts: Math.floor(Date.now()/1000),
        durationMs: 1,
        agents: 'ready',
        cron: 'ready',
        sessions: 'ready',
        models: 'ready',
        tools: 'ready'
      });
      break;
    }

    // ── AGENTS ──
    case 'agents.list': {
      res(ws, id, { agents: AGENTS });
      break;
    }

    case 'agents.create': {
      const agent = {
        id: params.id || randomUUID(),
        name: params.name,
        emoji: params.emoji || '🤖',
        model: params.model || 'claude-sonnet-4-6',
        description: params.description || '',
        system: params.system || 'Du bist ein hilfreicher Agent.'
      };
      AGENTS.push(agent);
      // Persist
      try {
        const { writeFileSync } = await import('fs');
        writeFileSync(agentsFile, JSON.stringify(AGENTS, null, 2));
      } catch(e) {}
      res(ws, id, { agent });
      break;
    }

    case 'agents.delete': {
      AGENTS = AGENTS.filter(a => a.id !== params.agentId);
      try {
        const { writeFileSync } = await import('fs');
        writeFileSync(agentsFile, JSON.stringify(AGENTS, null, 2));
      } catch(e) {}
      res(ws, id, { ok: true });
      break;
    }

    // ── SESSIONS ──
    case 'sessions.list': {
      const limit = params.limit || 50;
      const sessions = stmt.sessionList.all(limit);
      res(ws, id, { sessions: sessions.map(sessionView), total: sessions.length });
      break;
    }

    case 'sessions.create': {
      const key = params.key || 'session:' + randomUUID();
      const sessionId = randomUUID();
      const label = params.label || key;
      const agentId = params.agentId || null;

      try {
        stmt.sessionCreate.run(sessionId, key, label, agentId);
      } catch(e) {
        // Session existiert schon
      }

      const session = stmt.sessionGet.get(key);

      // Erste Nachricht senden wenn angegeben
      if (params.message) {
        // Nicht blockierend antworten, dann Nachricht verarbeiten
        res(ws, id, { sessionId, key, session: sessionView(session) });
        processMessage(ws, key, params.message, agentId, params.model);
        return;
      }

      res(ws, id, { sessionId, key, session: sessionView(session) });
      break;
    }

    case 'sessions.send': {
      const { key, message } = params;
      if (!key || !message) { err(ws, id, 'INVALID', 'key und message erforderlich'); return; }

      const session = stmt.sessionGet.get(key);
      const agentId = session?.agent_id || null;

      res(ws, id, { ok: true, queued: true });
      processMessage(ws, key, message, agentId, params.model);
      break;
    }

    case 'sessions.messages': {
      const { key, limit = 100 } = params;
      const messages = stmt.msgList.all(key, limit);
      res(ws, id, { messages: messages.map(m => ({
        role: m.role,
        content: m.content,
        ts: m.ts
      }))});
      break;
    }

    case 'sessions.abort': {
      const { key } = params;
      const active = activeSessions.get(key);
      if (active) {
        active.abortController.abort();
        activeSessions.delete(key);
        stmt.sessionSetActive.run(0, key);
      }
      res(ws, id, { ok: true });
      break;
    }

    // ── MODELS ──
    case 'models.list': {
      res(ws, id, { models: [
        { id: 'claude-opus-4-6', name: 'Claude Opus 4.6', description: 'Stärkste Reasoning, teuer' },
        { id: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6', description: 'Bestes Preis-Leistungs-Verhältnis' },
        { id: 'claude-haiku-4-5-20251001', name: 'Claude Haiku 4.5', description: 'Schnell & günstig, Scoring & Alerts' }
      ]});
      break;
    }

    // ── CRON ──
    case 'cron.list': {
      const jobs = stmt.cronList.all();
      res(ws, id, { jobs: jobs.map(cronView) });
      break;
    }

    case 'cron.add': {
      const jobId = randomUUID();
      const name = params.name;
      const expr = params.schedule?.expr || params.expr;
      const message = params.payload?.message || params.message || '';
      const agentId = params.agentId || null;
      const model = params.payload?.model || params.model || 'claude-sonnet-4-6';

      if (!name || !expr) { err(ws, id, 'INVALID', 'name und schedule.expr erforderlich'); return; }
      if (!cron.validate(expr)) { err(ws, id, 'INVALID', 'Ungültiger Cron-Ausdruck'); return; }

      stmt.cronInsert.run(jobId, name, expr, message, agentId, model);
      const job = stmt.cronGet.get(jobId);
      scheduleCron(job);

      res(ws, id, { id: jobId, job: cronView(job) });
      broadcast({ type: 'event', event: 'cron.created', payload: cronView(job) });
      break;
    }

    case 'cron.update': {
      const { id: jobId, patch } = params;
      stmt.cronPatch.run(patch?.name || null, patch?.expr || null, patch?.enabled ?? null, jobId);
      const job = stmt.cronGet.get(jobId);
      if (job) scheduleCron(job);
      res(ws, id, { job: cronView(job) });
      break;
    }

    case 'cron.remove': {
      const jobId = params.id;
      if (cronHandles.has(jobId)) { cronHandles.get(jobId).stop(); cronHandles.delete(jobId); }
      stmt.cronDelete.run(jobId);
      res(ws, id, { ok: true });
      break;
    }

    case 'cron.run': {
      const job = stmt.cronGet.get(params.id);
      if (!job) { err(ws, id, 'NOT_FOUND', 'Cron-Job nicht gefunden'); return; }
      res(ws, id, { ok: true, running: true });
      runCronJob(job); // fire and forget
      break;
    }

    case 'cron.runs': {
      const runs = db.prepare('SELECT * FROM cron_runs WHERE cron_id = ? ORDER BY started_at DESC LIMIT ?')
                     .all(params.id, params.limit || 20);
      res(ws, id, { runs });
      break;
    }

    default:
      err(ws, id, 'METHOD_NOT_FOUND', `Unbekannte Methode: ${method}`);
  }
}

// ─── MESSAGE PROCESSING — Agentic Loop mit Tool Use ──────────────────────────

async function processMessage(ws, sessionKey, userMessage, agentId, modelOverride) {
  const agent = agentId ? getAgent(agentId) : null;
  const model = modelOverride || agent?.model || 'claude-sonnet-4-6';
  const system = agent?.system || 'Du bist ein hilfreicher Assistent.';

  // User-Nachricht speichern
  stmt.msgInsert.run(randomUUID(), sessionKey, 'user', userMessage);
  stmt.sessionUpdate.run(sessionKey);
  stmt.sessionSetActive.run(1, sessionKey);

  // Bisherige Nachrichten laden für Kontext
  const history = stmt.msgList.all(sessionKey, 50)
    .filter(m => m.role === 'user' || m.role === 'assistant')
    .map(m => ({ role: m.role, content: m.content }));

  broadcast({ type: 'event', event: 'chat.message', payload: {
    sessionKey, role: 'user', content: userMessage
  }});

  const abortController = new AbortController();
  activeSessions.set(sessionKey, { abortController });

  try {
    await agenticLoop(sessionKey, model, system, history, abortController);
  } catch(e) {
    if (e.name !== 'AbortError') {
      const errMsg = `⚠ Fehler: ${e.message}`;
      stmt.msgInsert.run(randomUUID(), sessionKey, 'system', errMsg);
      broadcast({ type: 'event', event: 'chat.message', payload: {
        sessionKey, role: 'system', content: errMsg
      }});
      console.error(`[AGENT] ${sessionKey} Fehler:`, e.message);
    }
  } finally {
    activeSessions.delete(sessionKey);
    stmt.sessionSetActive.run(0, sessionKey);
    broadcast({ type: 'event', event: 'session.done', payload: { sessionKey } });
  }
}

async function agenticLoop(sessionKey, model, system, messages, abortController, depth = 0) {
  if (depth > 10) return; // Max 10 Tool-Runden

  let fullText = '';
  const toolUseBlocks = [];
  let stopReason = 'end_turn';

  // Streaming-Antwort
  const stream = anthropic.messages.stream({
    model,
    max_tokens: 4096,
    system,
    tools: TOOL_DEFINITIONS,
    messages
  }, { signal: abortController.signal });

  for await (const chunk of stream) {
    if (chunk.type === 'content_block_delta') {
      if (chunk.delta?.type === 'text_delta') {
        fullText += chunk.delta.text;
        broadcast({ type: 'event', event: 'chat.delta', payload: {
          sessionKey, delta: chunk.delta.text
        }});
      }
    }
    if (chunk.type === 'message_delta') {
      stopReason = chunk.delta?.stop_reason || stopReason;
    }
    if (chunk.type === 'content_block_start' && chunk.content_block?.type === 'tool_use') {
      toolUseBlocks.push({ ...chunk.content_block, input: '' });
    }
    if (chunk.type === 'content_block_delta' && chunk.delta?.type === 'input_json_delta') {
      if (toolUseBlocks.length > 0) {
        toolUseBlocks[toolUseBlocks.length - 1].input += chunk.delta.partial_json;
      }
    }
  }

  // Text-Antwort speichern
  if (fullText) {
    stmt.msgInsert.run(randomUUID(), sessionKey, 'assistant', fullText);
    stmt.sessionUpdate.run(sessionKey);
    broadcast({ type: 'event', event: 'chat.message', payload: {
      sessionKey, role: 'assistant', content: fullText
    }});
  }

  // Tool-Calls ausführen wenn nötig
  if (stopReason === 'tool_use' && toolUseBlocks.length > 0) {
    const assistantContent = [];
    if (fullText) assistantContent.push({ type: 'text', text: fullText });

    for (const toolBlock of toolUseBlocks) {
      let toolInput = {};
      try { toolInput = JSON.parse(toolBlock.input || '{}'); } catch(e) {}

      // Tool-Call dem User anzeigen
      const toolNotice = `🔧 Tool: \`${toolBlock.name}\``;
      broadcast({ type: 'event', event: 'chat.message', payload: {
        sessionKey, role: 'tool', content: toolNotice
      }});

      assistantContent.push({
        type: 'tool_use',
        id: toolBlock.id,
        name: toolBlock.name,
        input: toolInput
      });

      // Tool ausführen
      const result = await executeTool(toolBlock.name, toolInput);
      const resultStr = JSON.stringify(result, null, 2);

      // Tool-Result loggen
      const resultNotice = `✅ \`${toolBlock.name}\` → ${resultStr.slice(0, 200)}`;
      stmt.msgInsert.run(randomUUID(), sessionKey, 'tool', resultNotice);
      broadcast({ type: 'event', event: 'chat.message', payload: {
        sessionKey, role: 'tool', content: resultNotice
      }});

      // Nächste Iteration vorbereiten
      messages = [
        ...messages,
        { role: 'assistant', content: assistantContent },
        {
          role: 'user',
          content: [{
            type: 'tool_result',
            tool_use_id: toolBlock.id,
            content: resultStr
          }]
        }
      ];
    }

    // Weitermachen mit Tool-Ergebnissen
    await agenticLoop(sessionKey, model, system, messages, abortController, depth + 1);
  }
}

// ─── VIEW HELPERS ─────────────────────────────────────────────────────────────

function sessionView(s) {
  if (!s) return null;
  return {
    sessionId: s.id,
    key: s.key,
    label: s.label,
    agentId: s.agent_id,
    createdAt: s.created_at,
    lastActivity: s.last_activity,
    messageCount: s.message_count,
    active: s.active === 1
  };
}

function cronView(c) {
  if (!c) return null;
  return {
    id: c.id,
    name: c.name,
    expr: c.expr,
    description: c.message ? c.message.slice(0, 60) + '…' : '',
    message: c.message,
    agentId: c.agent_id,
    model: c.model,
    enabled: c.enabled === 1,
    lastRun: c.last_run,
    runCount: c.run_count,
    createdAt: c.created_at
  };
}

// ─── HTTP ROUTES ──────────────────────────────────────────────────────────────

app.use(express.json());

// Health endpoint (kein Auth)
app.get('/health', (req, res) => {
  res.json({ ok: true, ts: Date.now(), agents: AGENTS.length, clients: clients.size });
});

// Cockpit HTML servieren
app.get('/', (req, res) => {
  const cockpitPath = join(__dirname, '..', 'agent-cockpit.html');
  if (existsSync(cockpitPath)) res.sendFile(cockpitPath);
  else res.send('<h2>Agent Hub läuft. Öffne agent-cockpit.html im Browser.</h2>');
});

// ─── STARTUP ──────────────────────────────────────────────────────────────────

loadCrons();

httpServer.listen(PORT, '0.0.0.0', () => {
  console.log('');
  console.log('╔══════════════════════════════════════╗');
  console.log('║              Agent Hub               ║');
  console.log(`║  WebSocket: ws://0.0.0.0:${PORT}       ║`);
  console.log(`║  HTTP:      http://0.0.0.0:${PORT}       ║`);
  console.log('╚══════════════════════════════════════╝');
  console.log('');
  console.log(`Agents geladen: ${AGENTS.length}`);
  console.log(`Auth Token: ${AUTH_TOKEN.slice(0,8)}…`);
  console.log('');
});

// Graceful shutdown
process.on('SIGTERM', () => {
  console.log('[HUB] Shutdown…');
  for (const handle of cronHandles.values()) handle.stop();
  httpServer.close(() => process.exit(0));
});
