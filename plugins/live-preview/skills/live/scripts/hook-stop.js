'use strict';
// Stop hook: runs every time Claude finishes a response.
// Always captures the final assistant message (so "/live-preview:live push" works
// even with auto off), then publishes to the live view only when auto mode is on.
// Must never block Claude Code: all errors are logged and the exit code is always 0.

const fs = require('fs');
const path = require('path');
const lib = require('./lib');

function readStdin() {
  return new Promise((resolve) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c) => (data += c));
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', () => resolve(data));
    setTimeout(() => resolve(data), 3000).unref();
  });
}

async function main() {
  let input = {};
  try {
    input = JSON.parse(await readStdin());
  } catch {}

  // Only mirror the main conversation, not subagent stops.
  if (input.agent_id) return;

  let text =
    typeof input.last_assistant_message === 'string' && input.last_assistant_message.trim()
      ? input.last_assistant_message
      : null;
  if (!text && input.transcript_path && fs.existsSync(input.transcript_path)) {
    text = lib.extractLastAssistantText(input.transcript_path);
  }
  if (!text) return;

  const cwd = input.cwd || process.cwd();
  lib.capture(text, {
    session_id: input.session_id || null,
    cwd,
    project: path.basename(cwd),
    capturedAt: new Date().toISOString(),
  });

  const cfg = lib.loadConfig();
  if (!cfg.auto) return;

  lib.publish();
  if (cfg.destination === 'browser') {
    await lib.ensureServer(cfg.port);
    await lib.notifyServer(cfg.port);
  }
  // destination "ide": nothing else to do — the editor auto-reloads live.md on change.
}

main()
  .catch((e) => lib.log(lib.FILES.hookLog, `hook-stop error: ${(e && e.stack) || e}`))
  .finally(() => process.exit(0));
