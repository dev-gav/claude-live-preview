'use strict';
// Shared state/config/server helpers for the live-preview plugin.
// State lives under <claude-config-dir>/live-preview (usually ~/.claude/live-preview):
//   config.json   user settings (auto, destination, editor, port, history)
//   captured.md   most recent assistant response (always written by the Stop hook)
//   live.md       the published response the viewer/editor actually shows
//   *.json        metadata sidecars for the two files above
//   history/      the last N published responses (<epoch-ms>.md + .json each)
//   server.json   pid/port of the running viewer server
//   *.log         hook and server logs

const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const { spawn } = require('child_process');

const STATE_DIR = path.join(
  process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'),
  'live-preview'
);

const FILES = {
  config: path.join(STATE_DIR, 'config.json'),
  capturedMd: path.join(STATE_DIR, 'captured.md'),
  capturedMeta: path.join(STATE_DIR, 'captured.json'),
  liveMd: path.join(STATE_DIR, 'live.md'),
  liveMeta: path.join(STATE_DIR, 'live.json'),
  historyDir: path.join(STATE_DIR, 'history'),
  serverInfo: path.join(STATE_DIR, 'server.json'),
  serverLog: path.join(STATE_DIR, 'server.log'),
  hookLog: path.join(STATE_DIR, 'hook.log'),
};

const DEFAULT_CONFIG = {
  auto: false,
  destination: 'browser', // 'browser' | 'ide'
  editor: 'code',
  port: 7878,
  history: 10, // how many published responses to keep browsable
};

const EDITOR_NAME_RE = /^[A-Za-z0-9_.-]+$/;
// Editors that support "-r" (reuse the current window instead of opening a new one).
const VSCODE_FAMILY = new Set(['code', 'code-insiders', 'codium', 'vscodium', 'cursor', 'windsurf']);

const PLACEHOLDER_MD = [
  '# live-preview',
  '',
  'Waiting for the first response…',
  '',
  'With auto mode on, the next Claude Code response will appear here as soon as it finishes.',
  'You can also send one on demand with `/live-preview:live push`.',
].join('\n');

function ensureStateDir() {
  fs.mkdirSync(STATE_DIR, { recursive: true });
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

// Write via tmp+rename so watchers (editors, the server) never see a half-written file.
// Falls back to a direct write if rename fails (e.g. target locked on Windows).
function writeFileAtomic(file, data) {
  ensureStateDir();
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, data);
  try {
    fs.renameSync(tmp, file);
  } catch {
    fs.writeFileSync(file, data);
    try { fs.unlinkSync(tmp); } catch {}
  }
}

function loadConfig() {
  const cfg = { ...DEFAULT_CONFIG, ...readJson(FILES.config, {}) };
  if (cfg.destination !== 'ide') cfg.destination = 'browser';
  if (typeof cfg.editor !== 'string' || !EDITOR_NAME_RE.test(cfg.editor)) cfg.editor = DEFAULT_CONFIG.editor;
  cfg.port = Number(cfg.port);
  if (!Number.isInteger(cfg.port) || cfg.port < 1024 || cfg.port > 65535) cfg.port = DEFAULT_CONFIG.port;
  cfg.history = Number(cfg.history);
  if (!Number.isInteger(cfg.history) || cfg.history < 1 || cfg.history > 100) cfg.history = DEFAULT_CONFIG.history;
  return cfg;
}

function saveConfig(cfg) {
  writeFileAtomic(FILES.config, JSON.stringify(cfg, null, 2) + '\n');
}

function log(file, msg) {
  try {
    ensureStateDir();
    try {
      if (fs.statSync(file).size > 256 * 1024) fs.truncateSync(file, 0);
    } catch {}
    fs.appendFileSync(file, `[${new Date().toISOString()}] ${msg}\n`);
  } catch {}
}

function capture(markdown, meta) {
  writeFileAtomic(FILES.capturedMd, markdown);
  writeFileAtomic(FILES.capturedMeta, JSON.stringify(meta, null, 2) + '\n');
}

// Promote the captured response to the published live view. Returns its metadata,
// or null if nothing has been captured yet.
function publish() {
  let md;
  try {
    md = fs.readFileSync(FILES.capturedMd, 'utf8');
  } catch {
    return null;
  }
  const meta = readJson(FILES.capturedMeta, {});
  meta.publishedAt = new Date().toISOString();
  writeFileAtomic(FILES.liveMd, md);
  writeFileAtomic(FILES.liveMeta, JSON.stringify(meta, null, 2) + '\n');
  appendHistory(md, meta, loadConfig().history);
  return meta;
}

// --- response history ---
// Every publish is also copied into history/<epoch-ms>.md (+ .json sidecar) so
// the viewer can page back through recent responses. Placeholders never land here.

function appendHistory(markdown, meta, cap) {
  fs.mkdirSync(FILES.historyDir, { recursive: true });
  const newest = listHistory()[0];
  // Re-publishing the same capture (e.g. push twice) refreshes it, not duplicates it.
  if (newest && newest.meta.capturedAt === meta.capturedAt && newest.markdown === markdown) {
    writeFileAtomic(path.join(FILES.historyDir, newest.id + '.json'), JSON.stringify(meta, null, 2) + '\n');
    return;
  }
  let id = Date.now();
  while (fs.existsSync(path.join(FILES.historyDir, id + '.md'))) id++;
  writeFileAtomic(path.join(FILES.historyDir, id + '.md'), markdown);
  writeFileAtomic(path.join(FILES.historyDir, id + '.json'), JSON.stringify(meta, null, 2) + '\n');
  pruneHistory(cap);
}

// All stored responses, newest first: [{ id, markdown, meta }].
function listHistory() {
  let files;
  try {
    files = fs.readdirSync(FILES.historyDir);
  } catch {
    return [];
  }
  return files
    .filter((f) => /^\d+\.md$/.test(f))
    .map((f) => f.slice(0, -3))
    .sort((a, b) => Number(b) - Number(a))
    .map((id) => {
      try {
        return {
          id,
          markdown: fs.readFileSync(path.join(FILES.historyDir, id + '.md'), 'utf8'),
          meta: readJson(path.join(FILES.historyDir, id + '.json'), {}),
        };
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

function pruneHistory(cap) {
  const keep = Number.isInteger(cap) && cap >= 1 ? cap : DEFAULT_CONFIG.history;
  for (const e of listHistory().slice(keep)) {
    try { fs.unlinkSync(path.join(FILES.historyDir, e.id + '.md')); } catch {}
    try { fs.unlinkSync(path.join(FILES.historyDir, e.id + '.json')); } catch {}
  }
}

// Make sure live.md exists so the viewer/editor has something to show before
// the first response lands.
function publishPlaceholderIfEmpty() {
  if (fs.existsSync(FILES.liveMd)) return;
  writeFileAtomic(FILES.liveMd, PLACEHOLDER_MD);
  writeFileAtomic(FILES.liveMeta, JSON.stringify({ placeholder: true }, null, 2) + '\n');
}

// --- transcript fallback (older Claude Code versions without last_assistant_message) ---

// Scan the transcript JSONL from the end for the last main-thread assistant
// message that contains text. Only the tail is read so huge transcripts stay cheap.
function extractLastAssistantText(transcriptPath) {
  const TAIL_BYTES = 8 * 1024 * 1024;
  let text;
  const stat = fs.statSync(transcriptPath);
  const size = Math.min(stat.size, TAIL_BYTES);
  const buf = Buffer.alloc(size);
  const fd = fs.openSync(transcriptPath, 'r');
  try {
    fs.readSync(fd, buf, 0, size, stat.size - size);
  } finally {
    fs.closeSync(fd);
  }
  text = buf.toString('utf8');
  if (size < stat.size) text = text.slice(text.indexOf('\n') + 1);

  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (!line) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (entry.type !== 'assistant' || entry.isSidechain) continue;
    const content = entry.message && entry.message.content;
    if (!Array.isArray(content)) continue;
    const parts = content
      .filter((b) => b && b.type === 'text' && typeof b.text === 'string' && b.text.trim())
      .map((b) => b.text);
    if (parts.length) return parts.join('\n\n');
  }
  return null;
}

// --- viewer server management ---

function viewerUrl(port) {
  return `http://127.0.0.1:${port}/`;
}

// Minimal JSON client for the plugin's own loopback server. Built on the core
// `http` module (works on Node 16+) rather than global fetch/AbortSignal.timeout,
// so the plugin doesn't require Node 18. Only ever called against 127.0.0.1 with
// a GET or a body-less POST. Error semantics match what serverHealth() expects:
// a timeout throws with name "TimeoutError"; a non-2xx throws "HTTP <status>".
function fetchJson(url, options = {}, timeoutMs = 1000) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method: options.method || 'GET' }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (data += c));
      res.on('end', () => {
        const status = res.statusCode || 0;
        if (status < 200 || status >= 300) return reject(new Error(`HTTP ${status}`));
        try {
          resolve(JSON.parse(data));
        } catch (e) {
          reject(e);
        }
      });
    });
    req.setTimeout(timeoutMs, () => {
      const err = new Error(`request timed out after ${timeoutMs}ms`);
      err.name = 'TimeoutError';
      req.destroy(err); // emits 'error' with this err → rejects below
    });
    req.on('error', reject);
    req.end();
  });
}

// null = nothing listening; {foreign:true} = some other program owns the port.
async function serverHealth(port) {
  try {
    const body = await fetchJson(`http://127.0.0.1:${port}/healthz`);
    return body && body.app === 'live-preview' ? body : { foreign: true };
  } catch (e) {
    if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) return { foreign: true };
    return e && e.message && e.message.startsWith('HTTP ') ? { foreign: true } : null;
  }
}

async function ensureServer(port) {
  let health = await serverHealth(port);
  if (health && !health.foreign) return health;
  if (health && health.foreign) {
    throw new Error(
      `Port ${port} is already in use by another program. Pick a different one with: /live-preview:live port <number>`
    );
  }
  ensureStateDir();
  const out = fs.openSync(FILES.serverLog, 'a');
  const child = spawn(process.execPath, [path.join(__dirname, 'server.js')], {
    detached: true,
    stdio: ['ignore', out, out],
    windowsHide: true,
  });
  child.unref();
  fs.closeSync(out);
  for (let i = 0; i < 25; i++) {
    await new Promise((r) => setTimeout(r, 200));
    health = await serverHealth(port);
    if (health && !health.foreign) return health;
  }
  throw new Error(`live-preview server failed to start on port ${port}. See ${FILES.serverLog}`);
}

async function notifyServer(port) {
  for (let i = 0; i < 5; i++) {
    try {
      await fetchJson(`http://127.0.0.1:${port}/notify`, { method: 'POST' });
      return true;
    } catch {
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  return false;
}

async function shutdownServer(port) {
  const ports = new Set([port]);
  const info = readJson(FILES.serverInfo, null);
  if (info && Number.isInteger(info.port)) ports.add(info.port);
  let stopped = false;
  for (const p of ports) {
    try {
      await fetchJson(`http://127.0.0.1:${p}/shutdown`, { method: 'POST' });
      stopped = true;
    } catch {}
  }
  if (!stopped && info && info.pid) {
    try {
      process.kill(info.pid);
      stopped = true;
    } catch {}
  }
  try { fs.unlinkSync(FILES.serverInfo); } catch {}
  return stopped;
}

// --- opening destinations ---
// LIVE_PREVIEW_NO_OPEN=1 suppresses launching real windows (used by tests).

function openBrowser(url) {
  if (process.env.LIVE_PREVIEW_NO_OPEN) return;
  let child;
  if (process.platform === 'win32') {
    child = spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true });
  } else if (process.platform === 'darwin') {
    child = spawn('open', [url], { detached: true, stdio: 'ignore' });
  } else {
    child = spawn('xdg-open', [url], { detached: true, stdio: 'ignore' });
  }
  child.on('error', () => {});
  child.unref();
}

function openEditor(editor, file) {
  if (process.env.LIVE_PREVIEW_NO_OPEN) return;
  if (!EDITOR_NAME_RE.test(editor)) throw new Error(`Invalid editor command name: ${editor}`);
  const args = VSCODE_FAMILY.has(editor) ? ['-r', file] : [file];
  // shell:true resolves .cmd shims on Windows (code, cursor, ... are batch files).
  const cmd = `${editor} ${args.map((a) => `"${a}"`).join(' ')}`;
  const child = spawn(cmd, { shell: true, detached: true, stdio: 'ignore', windowsHide: true });
  child.on('error', () => {});
  child.unref();
}

module.exports = {
  STATE_DIR,
  FILES,
  DEFAULT_CONFIG,
  EDITOR_NAME_RE,
  PLACEHOLDER_MD,
  ensureStateDir,
  readJson,
  writeFileAtomic,
  loadConfig,
  saveConfig,
  log,
  capture,
  publish,
  publishPlaceholderIfEmpty,
  listHistory,
  pruneHistory,
  extractLastAssistantText,
  viewerUrl,
  serverHealth,
  ensureServer,
  notifyServer,
  shutdownServer,
  openBrowser,
  openEditor,
};
