/**
 * Smoke test — runs in CI and locally.
 *
 *   1. Spawns the server on a random port with a stub Anthropic key
 *   2. Polls /health until it responds (or times out)
 *   3. Asserts the response shape
 *   4. Verifies that telegram_send / supabase_query return clear errors
 *      when their env vars are missing (i.e. no hard-coded defaults leaked back in)
 *   5. Shuts the server down and exits 0/1
 */

import { spawn } from 'child_process';
import { setTimeout as sleep } from 'timers/promises';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { tmpdir } from 'os';
import { unlinkSync, existsSync } from 'fs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const PORT = 4250 + Math.floor(Math.random() * 100); // avoid clashing with a running server
const DB_PATH = join(tmpdir(), `agent-hub-smoke-${Date.now()}.db`);

let serverProc;
let exitCode = 0;

function fail(msg) {
  console.error(`❌ ${msg}`);
  exitCode = 1;
}

function ok(msg) {
  console.log(`✅ ${msg}`);
}

async function waitForHealth(port, timeoutMs = 5000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/health`);
      if (r.ok) return r;
    } catch { /* not up yet */ }
    await sleep(100);
  }
  throw new Error(`/health did not respond within ${timeoutMs} ms`);
}

async function checkHealth() {
  const r = await waitForHealth(PORT);
  const j = await r.json();
  if (j.ok !== true)         fail(`/health: ok != true (got ${JSON.stringify(j)})`);
  else if (typeof j.ts !== 'number')   fail('/health: ts is not a number');
  else if (typeof j.agents !== 'number') fail('/health: agents is not a number');
  else if (typeof j.clients !== 'number') fail('/health: clients is not a number');
  else ok('/health responds with the expected shape');
}

async function checkToolGuards() {
  const tools = await import('../tools.js');
  const tg = await tools.executeTool('telegram_send', { message: 'x' });
  if (tg.ok === false && /TELEGRAM/.test(tg.error || ''))
    ok('telegram_send fails clearly when env is missing');
  else
    fail(`telegram_send guard didn't fire: ${JSON.stringify(tg)}`);

  const sb = await tools.executeTool('supabase_query', { table: 'whatever' });
  if (sb.ok === false && /SUPABASE/.test(sb.error || ''))
    ok('supabase_query fails clearly when env is missing');
  else
    fail(`supabase_query guard didn't fire: ${JSON.stringify(sb)}`);
}

async function checkServerRegistry() {
  const tools = await import('../tools.js');
  const keys = Object.keys(tools.SERVERS);
  if (keys.length === 0) {
    fail('SERVERS registry is empty — examples/servers.example.json missing?');
    return;
  }
  // Demo registry must NOT contain real-looking public IPs
  for (const k of keys) {
    const ip = tools.SERVERS[k].ip;
    if (ip && !/^127\.|^10\.|^192\.168\.|^172\.(1[6-9]|2[0-9]|3[01])\./.test(ip)) {
      fail(`SERVERS.${k}.ip looks public (${ip}) — should be loopback/private in the example`);
      return;
    }
  }
  ok(`SERVERS registry loaded (${keys.length} entries, all loopback/private)`);
}

async function main() {
  // Make sure no real env vars from the host leak in
  const env = {
    ...process.env,
    ANTHROPIC_API_KEY: 'sk-ant-stub-for-smoke-test',
    PORT: String(PORT),
    TELEGRAM_BOT_TOKEN: '',
    TELEGRAM_ADMIN_CHAT_ID: '',
    SUPABASE_URL: '',
    SUPABASE_SERVICE_KEY: '',
    AGENT_HUB_TOKEN: 'smoke-test-token',
    DB_PATH,
  };

  serverProc = spawn('node', ['server.js'], {
    cwd: ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  serverProc.stdout.on('data', () => {});
  serverProc.stderr.on('data', () => {});

  try {
    await checkHealth();
    await checkServerRegistry();
    await checkToolGuards();
  } catch (e) {
    fail(e.message);
  } finally {
    serverProc.kill('SIGTERM');
    await new Promise(r => serverProc.once('exit', r));
    // Clean up the temp DB and its journal, if present.
    for (const p of [DB_PATH, `${DB_PATH}-journal`]) {
      if (existsSync(p)) { try { unlinkSync(p); } catch {} }
    }
  }

  if (exitCode !== 0) console.error('\n❌ smoke test failed');
  else console.log('\n✅ all smoke checks passed');
  process.exit(exitCode);
}

main();
