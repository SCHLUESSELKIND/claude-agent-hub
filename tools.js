/**
 * Agent Hub — Tool implementations
 * HTTP / SSH / Telegram / Supabase / Web fetch / RSS
 */

import { readFileSync, readdirSync, statSync, existsSync } from 'fs';
import { execSync } from 'child_process';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __dirname = dirname(fileURLToPath(import.meta.url));

// ─── SERVER-REGISTRY ──────────────────────────────────────────────────────────
// Loads servers.json (gitignored) if present, otherwise falls back to
// examples/servers.example.json. Replace with your own definitions in deployment.

function loadServers() {
  const userPath    = join(__dirname, 'servers.json');
  const examplePath = join(__dirname, 'examples', 'servers.example.json');
  const path = existsSync(userPath) ? userPath : examplePath;
  if (!existsSync(path)) return {};
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    console.error('[SERVERS] Failed to load registry:', e.message);
    return {};
  }
}

export const SERVERS = loadServers();

export const TOOL_DEFINITIONS = [
  {
    name: 'ssh_exec',
    description: 'Führt einen Shell-Befehl auf einem Remote-Server aus. Für Audits und Service-Checks.',
    input_schema: {
      type: 'object',
      properties: {
        server: { type: 'string', description: 'Server-Schlüssel aus der SERVERS-Registry (z.B. "primary")' },
        command: { type: 'string', description: 'Shell-Befehl der auf dem Server ausgeführt wird' }
      },
      required: ['server', 'command']
    }
  },
  {
    name: 'check_all_servers',
    description: 'Prüft Health und Services auf allen Servern aus der SERVERS-Registry.',
    input_schema: {
      type: 'object',
      properties: {},
      required: []
    }
  },
  {
    name: 'read_remote_file',
    description: 'Liest eine Datei von einem Remote-Server für Codebase-Analyse.',
    input_schema: {
      type: 'object',
      properties: {
        server: { type: 'string', description: 'Server-Schlüssel aus der SERVERS-Registry' },
        path: { type: 'string', description: 'Absoluter Pfad zur Datei' },
        max_lines: { type: 'number', description: 'Maximale Zeilen (default: 200)' }
      },
      required: ['server', 'path']
    }
  },
  {
    name: 'read_file',
    description: 'Liest eine Datei vom Server-Filesystem. Für Codebase-Analyse.',
    input_schema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absoluter Pfad zur Datei, z.B. /var/www/myapp/package.json' },
        max_lines: { type: 'number', description: 'Maximale Anzahl Zeilen (default: 200)' }
      },
      required: ['path']
    }
  },
  {
    name: 'list_directory',
    description: 'Listet Dateien und Verzeichnisse eines Pfads auf dem Server.',
    input_schema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absoluter Pfad zum Verzeichnis' },
        recursive: { type: 'boolean', description: 'Rekursiv auflisten? (default: false)' }
      },
      required: ['path']
    }
  },
  {
    name: 'grep_codebase',
    description: 'Sucht nach einem Pattern in einer Codebase (Sicherheits-Checks, API-Endpunkte, etc.)',
    input_schema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Verzeichnis zum Durchsuchen' },
        pattern: { type: 'string', description: 'Regex-Pattern (z.B. "process.env" oder "password" oder "console.log")' },
        file_pattern: { type: 'string', description: 'Datei-Filter, z.B. "*.js" oder "*.env*"' }
      },
      required: ['path', 'pattern']
    }
  },
  {
    name: 'http_check',
    description: 'Prüft ob eine URL oder ein Port erreichbar ist. Gibt Status-Code und Antwortzeit zurück.',
    input_schema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'URL oder http://host:port zu prüfen' },
        timeout_ms: { type: 'number', description: 'Timeout in Millisekunden (default: 5000)' }
      },
      required: ['url']
    }
  },
  {
    name: 'check_services',
    description: 'Prüft alle in DEMO_SERVICES konfigurierten lokalen Services (HTTP /health) auf Erreichbarkeit.',
    input_schema: {
      type: 'object',
      properties: {},
      required: []
    }
  },
  {
    name: 'telegram_send',
    description: 'Sendet eine Nachricht via Telegram an den Admin.',
    input_schema: {
      type: 'object',
      properties: {
        message: { type: 'string', description: 'Nachricht die gesendet werden soll' },
        parse_mode: { type: 'string', description: 'HTML oder Markdown (default: Markdown)' }
      },
      required: ['message']
    }
  },
  {
    name: 'fetch_url',
    description: 'Lädt den Inhalt einer URL (Nachrichtenartikel, RSS, etc.) und gibt Text zurück.',
    input_schema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'URL die geladen werden soll' },
        selector: { type: 'string', description: 'Optional: CSS-Selektor für spezifischen Inhalt' }
      },
      required: ['url']
    }
  },
  {
    name: 'supabase_query',
    description: 'Führt eine PostgREST-Abfrage gegen eine Supabase-Instanz (Konfig via SUPABASE_URL/SUPABASE_SERVICE_KEY).',
    input_schema: {
      type: 'object',
      properties: {
        table: { type: 'string', description: 'Tabellenname' },
        select: { type: 'string', description: 'Spalten (default: *)' },
        filter: { type: 'string', description: 'PostgREST Filter z.B. status=eq.pending' },
        limit: { type: 'number', description: 'Maximale Anzahl Ergebnisse (default: 10)' }
      },
      required: ['table']
    }
  },
  {
    name: 'supabase_update',
    description: 'Aktualisiert einen Datensatz via PostgREST PATCH (Konfig via SUPABASE_URL/SUPABASE_SERVICE_KEY).',
    input_schema: {
      type: 'object',
      properties: {
        table: { type: 'string', description: 'Tabellenname' },
        filter: { type: 'string', description: 'PostgREST Filter z.B. id=eq.123' },
        data: { type: 'object', description: 'Daten die gesetzt werden sollen' }
      },
      required: ['table', 'filter', 'data']
    }
  },
  {
    name: 'fetch_news_sources',
    description: 'Holt aktuelle Artikel aus den in RSS_SOURCES definierten Feeds.',
    input_schema: {
      type: 'object',
      properties: {
        topic: { type: 'string', description: 'Thema/Keywords für die Suche' },
        sources: {
          type: 'array',
          items: { type: 'string' },
          description: 'Quellen: heise, golem, spiegel, faz, handelsblatt, wired, techcrunch'
        },
        limit: { type: 'number', description: 'Anzahl Artikel (default: 5)' }
      },
      required: []
    }
  }
];

// ─── TOOL AUSFÜHRUNG ──────────────────────────────────────────────────────────

const TELEGRAM_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
const TELEGRAM_CHAT  = process.env.TELEGRAM_ADMIN_CHAT_ID || '';

const SUPABASE_URL   = process.env.SUPABASE_URL || '';
const SUPABASE_KEY   = process.env.SUPABASE_SERVICE_KEY || '';

// Demo services — passen zur Demo-SERVERS-Registry oben.
// In Production: durch eigene Service-Liste ersetzen.
const DEMO_SERVICES = [
  { name: 'agent-hub', port: 4242 },
];

// Beispiel-RSS-Feeds. Für Production eigene Quellen eintragen.
const RSS_SOURCES = {
  wired:      'https://www.wired.com/feed/rss',
  techcrunch: 'https://techcrunch.com/feed/',
};

// ── SSH EXEC ──────────────────────────────────────────────────────────────────

const LOCAL_SERVER = 'primary'; // Schlüssel in der SERVERS-Registry, der "lokal" ist

function execLocal(command) {
  return execSync(command, { encoding: 'utf8', timeout: 30000 }).trim();
}

function execRemote(srv, command) {
  return execSync(
    `ssh -i ${srv.key} -o StrictHostKeyChecking=no -o ConnectTimeout=10 ${srv.ssh} '${command.replace(/'/g, "'\\''")}'`,
    { encoding: 'utf8', timeout: 30000 }
  ).trim();
}

async function toolSshExec({ server, command }) {
  const srv = SERVERS[server];
  if (!srv) return { error: `Unbekannter Server: ${server}. Verfügbar: ${Object.keys(SERVERS).join(', ')}` };

  try {
    const output = server === LOCAL_SERVER ? execLocal(command) : execRemote(srv, command);
    return { ok: true, server, ip: srv.ip, output };
  } catch(e) {
    return { ok: false, server, ip: srv.ip, error: e.message, output: e.stdout?.trim() };
  }
}

// ── CHECK ALL SERVERS ─────────────────────────────────────────────────────────

async function toolCheckAllServers() {
  const results = {};

  for (const [name, srv] of Object.entries(SERVERS)) {
    const serverResult = { label: srv.label, ip: srv.ip, services: [], ok: false };

    const isLocal = name === LOCAL_SERVER;

    // Basis-Connectivity
    try {
      const uptimeCmd = 'uptime && df -h / | tail -1';
      const uptime = isLocal ? execLocal(uptimeCmd) : execRemote(srv, uptimeCmd);
      serverResult.ok = true;
      serverResult.system = uptime;
    } catch(e) {
      serverResult.ok = false;
      serverResult.error = isLocal ? e.message : 'SSH nicht erreichbar';
      results[name] = serverResult;
      continue;
    }

    // Service-Checks: lokal via HTTP, remote via SSH+curl
    for (const svc of srv.services) {
      const start = Date.now();
      if (isLocal) {
        try {
          const controller = new AbortController();
          setTimeout(() => controller.abort(), 3000);
          const res = await fetch(`http://127.0.0.1:${svc.port}/health`, { signal: controller.signal })
            .catch(() => fetch(`http://127.0.0.1:${svc.port}/`, { signal: controller.signal }));
          serverResult.services.push({ name: svc.name, port: svc.port, ok: true, status: res.status, latency_ms: Date.now() - start });
        } catch {
          serverResult.services.push({ name: svc.name, port: svc.port, ok: false, error: 'nicht erreichbar' });
        }
      } else {
        try {
          const check = execRemote(srv, `curl -s -o /dev/null -w "%{http_code}" --max-time 2 http://localhost:${svc.port}/ 2>/dev/null || echo 000`);
          const status = parseInt(check) || 0;
          serverResult.services.push({ name: svc.name, port: svc.port, ok: status > 0 && status < 500, status, latency_ms: Date.now() - start });
        } catch {
          serverResult.services.push({ name: svc.name, port: svc.port, ok: false, error: 'nicht erreichbar' });
        }
      }
    }

    const down = serverResult.services.filter(s => !s.ok);
    serverResult.summary = down.length === 0
      ? `✅ Alle ${serverResult.services.length} Services OK`
      : `🔴 ${down.length} ausgefallen: ${down.map(d => d.name).join(', ')}`;

    results[name] = serverResult;
  }

  const totalDown = Object.values(results).flatMap(r => r.services.filter(s => !s.ok)).length;
  return {
    checked: Object.keys(results).length,
    total_services_down: totalDown,
    servers: results,
    overall: totalDown === 0 ? '✅ Alle Server gesund' : `🔴 ${totalDown} Services ausgefallen`
  };
}

// ── READ REMOTE FILE ──────────────────────────────────────────────────────────

async function toolReadRemoteFile({ server, path, max_lines = 200 }) {
  const srv = SERVERS[server];
  if (!srv) return { error: `Unbekannter Server: ${server}` };

  try {
    const result = execSync(
      `ssh -i ${srv.key} -o StrictHostKeyChecking=no -o ConnectTimeout=10 ${srv.ssh} 'head -${max_lines} "${path}" 2>/dev/null || echo "DATEI_NICHT_GEFUNDEN"'`,
      { encoding: 'utf8', timeout: 15000 }
    );
    if (result.includes('DATEI_NICHT_GEFUNDEN')) return { ok: false, error: `Nicht gefunden: ${path}` };
    return { ok: true, server, path, content: result };
  } catch(e) {
    return { ok: false, error: e.message };
  }
}

export async function executeTool(toolName, toolInput) {
  console.log(`[TOOL] ${toolName}:`, JSON.stringify(toolInput).slice(0, 100));

  try {
    switch(toolName) {
      case 'ssh_exec':          return await toolSshExec(toolInput);
      case 'check_all_servers': return await toolCheckAllServers();
      case 'read_remote_file':  return await toolReadRemoteFile(toolInput);
      case 'read_file':        return await toolReadFile(toolInput);
      case 'list_directory':   return await toolListDirectory(toolInput);
      case 'grep_codebase':    return await toolGrepCodebase(toolInput);
      case 'http_check':       return await toolHttpCheck(toolInput);
      case 'check_services':   return await toolCheckServices();
      case 'telegram_send':    return await toolTelegramSend(toolInput);
      case 'fetch_url':        return await toolFetchUrl(toolInput);
      case 'supabase_query':   return await toolSupabaseQuery(toolInput);
      case 'supabase_update':  return await toolSupabaseUpdate(toolInput);
      case 'fetch_news_sources': return await toolFetchNews(toolInput);
      default:
        return { error: `Unbekanntes Tool: ${toolName}` };
    }
  } catch(e) {
    console.error(`[TOOL] ${toolName} Fehler:`, e.message);
    return { error: e.message };
  }
}

// ── READ FILE ─────────────────────────────────────────────────────────────────

async function toolReadFile({ path, max_lines = 200 }) {
  if (!existsSync(path)) return { ok: false, error: `Datei nicht gefunden: ${path}` };
  try {
    const content = readFileSync(path, 'utf8');
    const lines = content.split('\n');
    const truncated = lines.length > max_lines;
    return {
      ok: true,
      path,
      lines: lines.length,
      truncated,
      content: lines.slice(0, max_lines).join('\n')
    };
  } catch(e) {
    return { ok: false, error: e.message };
  }
}

// ── LIST DIRECTORY ────────────────────────────────────────────────────────────

async function toolListDirectory({ path, recursive = false }) {
  if (!existsSync(path)) return { ok: false, error: `Verzeichnis nicht gefunden: ${path}` };
  try {
    if (recursive) {
      const result = execSync(`find "${path}" -not -path "*/node_modules/*" -not -path "*/.git/*" -not -path "*/dist/*" -not -path "*/__pycache__/*" | head -100`, { encoding: 'utf8' });
      return { ok: true, path, entries: result.trim().split('\n') };
    }
    const entries = readdirSync(path).map(name => {
      try {
        const stat = statSync(`${path}/${name}`);
        return { name, type: stat.isDirectory() ? 'dir' : 'file', size: stat.size };
      } catch { return { name, type: 'unknown' }; }
    });
    return { ok: true, path, entries };
  } catch(e) {
    return { ok: false, error: e.message };
  }
}

// ── GREP CODEBASE ─────────────────────────────────────────────────────────────

async function toolGrepCodebase({ path, pattern, file_pattern }) {
  try {
    const fileArg = file_pattern ? `--include="${file_pattern}"` : '';
    const cmd = `grep -rn ${fileArg} "${pattern}" "${path}" --exclude-dir=node_modules --exclude-dir=.git --exclude-dir=dist 2>/dev/null | head -50`;
    const result = execSync(cmd, { encoding: 'utf8' });
    const matches = result.trim().split('\n').filter(Boolean);
    return { ok: true, pattern, path, matches, count: matches.length };
  } catch(e) {
    // grep returns exit code 1 if no matches — that's ok
    return { ok: true, pattern, path, matches: [], count: 0 };
  }
}

// ── HTTP CHECK ──────────────────────────────────────────────────────────────

async function toolHttpCheck({ url, timeout_ms = 5000 }) {
  const start = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout_ms);

  try {
    const res = await fetch(url, { signal: controller.signal, method: 'HEAD' });
    clearTimeout(timer);
    return {
      ok: res.ok,
      status: res.status,
      latency_ms: Date.now() - start,
      url
    };
  } catch(e) {
    clearTimeout(timer);
    return {
      ok: false,
      status: 0,
      error: e.name === 'AbortError' ? 'Timeout' : e.message,
      latency_ms: Date.now() - start,
      url
    };
  }
}

// ── CHECK ALL SERVICES ────────────────────────────────────────────────────────

async function toolCheckServices() {
  const results = await Promise.all(
    DEMO_SERVICES.map(async (svc) => {
      const start = Date.now();
      const controller = new AbortController();
      setTimeout(() => controller.abort(), 3000);

      try {
        const res = await fetch(`http://127.0.0.1:${svc.port}/health`, {
          signal: controller.signal
        }).catch(() =>
          fetch(`http://127.0.0.1:${svc.port}/`, { signal: controller.signal })
        );
        return {
          service: svc.name,
          port: svc.port,
          ok: true,
          status: res.status,
          latency_ms: Date.now() - start
        };
      } catch(e) {
        return {
          service: svc.name,
          port: svc.port,
          ok: false,
          error: e.name === 'AbortError' ? 'Timeout/nicht erreichbar' : e.message,
          latency_ms: Date.now() - start
        };
      }
    })
  );

  const down = results.filter(r => !r.ok);
  const up   = results.filter(r => r.ok);

  return {
    checked: results.length,
    up: up.length,
    down: down.length,
    services: results,
    summary: down.length === 0
      ? '✅ Alle Services erreichbar'
      : `🔴 ${down.length} Service(s) ausgefallen: ${down.map(d => d.service).join(', ')}`
  };
}

// ── TELEGRAM ──────────────────────────────────────────────────────────────────

async function toolTelegramSend({ message, parse_mode = 'Markdown' }) {
  if (!TELEGRAM_TOKEN || !TELEGRAM_CHAT) {
    return { ok: false, error: 'TELEGRAM_BOT_TOKEN und TELEGRAM_ADMIN_CHAT_ID müssen gesetzt sein.' };
  }
  const url = `https://api.telegram.org/bot${TELEGRAM_TOKEN}/sendMessage`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: TELEGRAM_CHAT,
      text: message,
      parse_mode
    })
  });
  const data = await res.json();
  return { ok: data.ok, message_id: data.result?.message_id, error: data.description };
}

// ── FETCH URL ─────────────────────────────────────────────────────────────────

async function toolFetchUrl({ url, selector }) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 agent-hub/1.0' },
    signal: AbortSignal.timeout(10000)
  });

  const contentType = res.headers.get('content-type') || '';
  const text = await res.text();

  // Einfaches HTML → Text (ohne DOM-Parser)
  const cleaned = text
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 8000);

  return {
    ok: res.ok,
    status: res.status,
    url,
    content_type: contentType,
    text: cleaned,
    length: cleaned.length
  };
}

// ── SUPABASE QUERY ────────────────────────────────────────────────────────────

async function toolSupabaseQuery({ table, select = '*', filter, limit = 10 }) {
  if (!SUPABASE_URL || !SUPABASE_KEY) {
    return { ok: false, error: 'SUPABASE_URL und SUPABASE_SERVICE_KEY müssen gesetzt sein.' };
  }
  let url = `${SUPABASE_URL}/rest/v1/${table}?select=${encodeURIComponent(select)}&limit=${limit}`;
  if (filter) url += `&${filter}`;

  const res = await fetch(url, {
    headers: {
      'apikey': SUPABASE_KEY,
      'Authorization': `Bearer ${SUPABASE_KEY}`,
      'Content-Type': 'application/json'
    }
  });

  if (!res.ok) {
    const err = await res.text();
    return { ok: false, error: err, status: res.status };
  }

  const data = await res.json();
  return { ok: true, rows: data, count: data.length };
}

// ── SUPABASE UPDATE ───────────────────────────────────────────────────────────

async function toolSupabaseUpdate({ table, filter, data }) {
  if (!SUPABASE_URL || !SUPABASE_KEY) {
    return { ok: false, error: 'SUPABASE_URL und SUPABASE_SERVICE_KEY müssen gesetzt sein.' };
  }
  const url = `${SUPABASE_URL}/rest/v1/${table}?${filter}`;

  const res = await fetch(url, {
    method: 'PATCH',
    headers: {
      'apikey': SUPABASE_KEY,
      'Authorization': `Bearer ${SUPABASE_KEY}`,
      'Content-Type': 'application/json',
      'Prefer': 'return=representation'
    },
    body: JSON.stringify(data)
  });

  if (!res.ok) {
    const err = await res.text();
    return { ok: false, error: err };
  }

  const result = await res.json();
  return { ok: true, updated: result };
}

// ── FETCH NEWS ────────────────────────────────────────────────────────────────

async function toolFetchNews({ topic, sources = ['heise', 'golem', 'techcrunch'], limit = 5 }) {
  const results = [];

  for (const source of sources.slice(0, 4)) {
    const feedUrl = RSS_SOURCES[source];
    if (!feedUrl) continue;

    try {
      const res = await fetch(feedUrl, {
        headers: { 'User-Agent': 'agent-hub/1.0' },
        signal: AbortSignal.timeout(8000)
      });
      const xml = await res.text();

      // Einfaches RSS-Parsing ohne externe Lib
      const items = xml.match(/<item>([\s\S]*?)<\/item>/g) || [];
      for (const item of items.slice(0, Math.ceil(limit / sources.length))) {
        const title = (item.match(/<title><!\[CDATA\[(.*?)\]\]><\/title>/) ||
                       item.match(/<title>(.*?)<\/title>/))?.[1] || '';
        const link  = (item.match(/<link>(.*?)<\/link>/) ||
                       item.match(/<link href="(.*?)"/))?.[1] || '';
        const desc  = (item.match(/<description><!\[CDATA\[(.*?)\]\]><\/description>/) ||
                       item.match(/<description>(.*?)<\/description>/))?.[1] || '';

        if (title && (!topic || title.toLowerCase().includes(topic.toLowerCase()) ||
            desc.toLowerCase().includes(topic.toLowerCase()))) {
          results.push({
            source,
            title: title.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'),
            link,
            summary: desc.replace(/<[^>]+>/g, '').slice(0, 300)
          });
        }
      }
    } catch(e) {
      results.push({ source, error: e.message });
    }
  }

  return {
    ok: true,
    topic: topic || 'alle',
    articles: results.slice(0, limit),
    count: results.length
  };
}
