'use strict';
// CLI behind the /live-preview:live command.
// Usage: node live.js [push | auto on|off | target browser|ide [editor] | status | port <n> | history <n> | help]
// No subcommand means "push".

const fs = require('fs');
const lib = require('./lib');

const HELP = `usage: /live-preview:live [subcommand]
  (none) or push        push the latest response to the configured viewer now
  auto on               automatically mirror every completed response
  auto off              stop automatic mirroring and the viewer server
  target browser        use the browser viewer
  target ide [editor]   use an IDE viewer (default editor: code)
  status                show configuration and server state
  port <number>         change the viewer server port (default 7878)
  history <number>      keep the last N responses browsable in the viewer (default 10)`;

function fmtTime(iso) {
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso || 'unknown';
  }
}

function destinationLabel(cfg) {
  return cfg.destination === 'ide' ? `ide (${cfg.editor})` : `browser (${lib.viewerUrl(cfg.port)})`;
}

// Publish the captured response, or a placeholder when nothing is captured yet.
function publishOrPlaceholder() {
  const meta = lib.publish();
  if (!meta) lib.publishPlaceholderIfEmpty();
  return meta;
}

// Bring the configured destination up to date and put it in front of the user.
// The browser is only opened when no viewer tab is connected, to avoid duplicates.
async function openDestination(cfg, { forceOpen = false } = {}) {
  if (cfg.destination === 'browser') {
    const health = await lib.ensureServer(cfg.port);
    await lib.notifyServer(cfg.port);
    if (forceOpen || !health.clients) lib.openBrowser(lib.viewerUrl(cfg.port));
    return `viewer: ${lib.viewerUrl(cfg.port)}`;
  }
  lib.openEditor(cfg.editor, lib.FILES.liveMd);
  return `opened ${lib.FILES.liveMd} in "${cfg.editor}"`;
}

async function cmdStatus() {
  const cfg = lib.loadConfig();
  const health = await lib.serverHealth(cfg.port);
  const captured = lib.readJson(lib.FILES.capturedMeta, null);
  const live = lib.readJson(lib.FILES.liveMeta, null);
  const lines = [
    'live-preview status',
    `  auto:         ${cfg.auto ? 'on' : 'off'}`,
    `  target:       ${destinationLabel(cfg)}`,
    `  editor:       ${cfg.editor}`,
    `  server:       ${
      health && !health.foreign
        ? `running (pid ${health.pid}, ${health.clients} viewer${health.clients === 1 ? '' : 's'} connected)`
        : health && health.foreign
          ? `port ${cfg.port} is used by another program — run: /live-preview:live port <number>`
          : 'not running'
    }`,
    `  history:      last ${cfg.history} responses (${lib.listHistory().length} stored)`,
    `  last capture: ${
      captured ? `${captured.project || 'unknown project'} · ${fmtTime(captured.capturedAt)}` : 'none yet'
    }`,
    `  live view:    ${
      live && !live.placeholder
        ? `${live.project || 'unknown project'} · published ${fmtTime(live.publishedAt)}`
        : 'nothing published yet'
    }`,
    `  state dir:    ${lib.STATE_DIR}`,
  ];
  return lines.join('\n');
}

async function main() {
  const cmd = (process.argv[2] || 'push').toLowerCase();
  const arg = process.argv[3];
  const cfg = lib.loadConfig();

  switch (cmd) {
    case 'auto': {
      const mode = (arg || '').toLowerCase();
      if (mode === 'on') {
        cfg.auto = true;
        lib.saveConfig(cfg);
        publishOrPlaceholder();
        const where = await openDestination(cfg);
        return `auto mirroring: on → ${destinationLabel(cfg)}\n${where}`;
      }
      if (mode === 'off') {
        cfg.auto = false;
        lib.saveConfig(cfg);
        const stopped = await lib.shutdownServer(cfg.port);
        return `auto mirroring: off${stopped ? ' (viewer server stopped)' : ''}`;
      }
      return `auto mirroring is ${cfg.auto ? 'on' : 'off'} — usage: /live-preview:live auto on|off`;
    }

    case 'target': {
      const dest = (arg || '').toLowerCase();
      if (dest === 'browser') {
        cfg.destination = 'browser';
        lib.saveConfig(cfg);
        publishOrPlaceholder();
        const where = await openDestination(cfg);
        return `target: browser\n${where}\nauto mirroring is ${cfg.auto ? 'on' : 'off — turn it on with /live-preview:live auto on'}`;
      }
      if (dest === 'ide') {
        const editor = process.argv[4];
        if (editor) {
          if (!lib.EDITOR_NAME_RE.test(editor)) {
            return `error: "${editor}" is not a valid editor command name (letters, digits, ".", "_", "-" only)`;
          }
          cfg.editor = editor;
        }
        cfg.destination = 'ide';
        lib.saveConfig(cfg);
        publishOrPlaceholder();
        // Browser viewer is no longer the target; shut its server down quietly.
        await lib.shutdownServer(cfg.port);
        const where = await openDestination(cfg);
        return `target: ide (${cfg.editor})\n${where}\nTip: press Ctrl+Shift+V (Cmd+Shift+V on Mac) in VS Code for the rendered markdown preview.\nauto mirroring is ${cfg.auto ? 'on' : 'off — turn it on with /live-preview:live auto on'}`;
      }
      return `target is ${destinationLabel(cfg)} — usage: /live-preview:live target browser|ide [editor]`;
    }

    case 'push': {
      const meta = lib.publish();
      if (!meta) {
        return 'nothing to push yet — finish any Claude Code response first (the Stop hook captures it), then run push again';
      }
      const where = await openDestination(cfg);
      return `pushed latest response (${meta.project || 'unknown project'} · captured ${fmtTime(meta.capturedAt)})\n${where}`;
    }

    case 'port': {
      const port = Number(arg);
      if (!Number.isInteger(port) || port < 1024 || port > 65535) {
        return 'error: port must be an integer between 1024 and 65535';
      }
      const wasRunning = !!(await lib.serverHealth(cfg.port).then((h) => h && !h.foreign));
      await lib.shutdownServer(cfg.port);
      cfg.port = port;
      lib.saveConfig(cfg);
      if (wasRunning && cfg.destination === 'browser') {
        await lib.ensureServer(cfg.port);
        await lib.notifyServer(cfg.port);
        return `port changed to ${port}; viewer restarted at ${lib.viewerUrl(port)} (reload any open viewer tabs)`;
      }
      return `port changed to ${port}`;
    }

    case 'history': {
      if (arg === undefined) {
        return `history: keeping the last ${cfg.history} responses — usage: /live-preview:live history <number>`;
      }
      const n = Number(arg);
      if (!Number.isInteger(n) || n < 1 || n > 100) {
        return 'error: history must be an integer between 1 and 100';
      }
      cfg.history = n;
      lib.saveConfig(cfg);
      lib.pruneHistory(n);
      // Refresh any open viewer so its pager reflects the new cap.
      const health = await lib.serverHealth(cfg.port);
      if (health && !health.foreign) await lib.notifyServer(cfg.port);
      return `history: keeping the last ${n} responses`;
    }

    case 'status':
      return cmdStatus();

    case 'help':
      return HELP;

    default:
      return `unknown subcommand: "${cmd}"\n\n${HELP}\n\n${await cmdStatus()}`;
  }
}

main()
  .then((out) => {
    console.log(out);
    process.exit(0);
  })
  .catch((e) => {
    console.log(`error: ${(e && e.message) || e}`);
    process.exit(0);
  });
