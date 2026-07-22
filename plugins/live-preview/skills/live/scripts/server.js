'use strict';
// live-preview viewer server. Zero dependencies, binds to 127.0.0.1 only.
// Started detached by lib.ensureServer(); stopped via POST /shutdown.
//
// Endpoints:
//   GET  /                 viewer page
//   GET  /vendor/marked.js vendored markdown renderer
//   GET  /content          { version, markdown, meta }
//   GET  /history          { version, entries: [{ id, markdown, meta }] } newest first
//   GET  /events           server-sent events; "data: <version>" on every publish
//   POST /notify           re-read live.md and broadcast to connected viewers
//   GET  /healthz          { app, pid, port, clients, version }
//   POST /shutdown         exit the server

const fs = require('fs');
const path = require('path');
const http = require('http');
const lib = require('./lib');

const ASSETS_DIR = path.join(__dirname, '..', 'assets');
const cfg = lib.loadConfig();
const PORT = cfg.port;

let markdown = lib.PLACEHOLDER_MD;
let meta = {};
let version = Date.now();
const clients = new Set();

function reload() {
  try {
    markdown = fs.readFileSync(lib.FILES.liveMd, 'utf8');
  } catch {
    markdown = lib.PLACEHOLDER_MD;
  }
  meta = lib.readJson(lib.FILES.liveMeta, {});
  version = Date.now();
}

function broadcast() {
  for (const res of clients) {
    try {
      res.write(`data: ${version}\n\n`);
    } catch {}
  }
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function sendFile(res, file, type) {
  fs.readFile(file, (err, data) => {
    if (err) return sendJson(res, 404, { error: 'not found' });
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
    res.end(data);
  });
}

reload();

const server = http.createServer((req, res) => {
  const url = (req.url || '/').split('?')[0];

  if (req.method === 'GET' && url === '/') {
    return sendFile(res, path.join(ASSETS_DIR, 'viewer.html'), 'text/html; charset=utf-8');
  }
  if (req.method === 'GET' && url === '/vendor/marked.js') {
    return sendFile(res, path.join(ASSETS_DIR, 'vendor', 'marked.min.js'), 'text/javascript; charset=utf-8');
  }
  if (req.method === 'GET' && url === '/content') {
    return sendJson(res, 200, { version, markdown, meta });
  }
  if (req.method === 'GET' && url === '/history') {
    let entries = lib.listHistory();
    // Nothing published yet (or pre-history state dir): show the live view as the only entry.
    if (!entries.length) entries = [{ id: 'live', markdown, meta }];
    return sendJson(res, 200, { version, entries });
  }
  if (req.method === 'GET' && url === '/healthz') {
    return sendJson(res, 200, { app: 'live-preview', pid: process.pid, port: PORT, clients: clients.size, version });
  }
  if (req.method === 'POST' && url === '/notify') {
    reload();
    broadcast();
    return sendJson(res, 200, { ok: true, version });
  }
  if (req.method === 'POST' && url === '/shutdown') {
    sendJson(res, 200, { ok: true });
    setTimeout(() => process.exit(0), 50);
    return;
  }
  if (req.method === 'GET' && url === '/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
    });
    res.write(`data: ${version}\n\n`);
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }
  sendJson(res, 404, { error: 'not found' });
});

// Keep idle SSE connections alive through proxies/timeouts.
setInterval(() => {
  for (const res of clients) {
    try {
      res.write(': ping\n\n');
    } catch {}
  }
}, 25000);

server.on('error', (err) => {
  console.error(`[live-preview] server error: ${err.message}`);
  process.exit(1);
});

server.listen(PORT, '127.0.0.1', () => {
  lib.writeFileAtomic(
    lib.FILES.serverInfo,
    JSON.stringify({ pid: process.pid, port: PORT, startedAt: new Date().toISOString() }, null, 2) + '\n'
  );
  console.log(`[live-preview] serving on http://127.0.0.1:${PORT}/ (pid ${process.pid})`);
});

process.on('exit', () => {
  try {
    const info = lib.readJson(lib.FILES.serverInfo, null);
    if (info && info.pid === process.pid) fs.unlinkSync(lib.FILES.serverInfo);
  } catch {}
});
