# claude-live-preview

A [Claude Code](https://claude.com/claude-code) plugin marketplace containing **live-preview**: mirror Claude's latest response into a live-updating, rendered markdown view — in your browser or your IDE.

Every time Claude finishes a response (with auto mode on), the final assistant message is captured and rendered instantly in a clean, theme-aware viewer. No refresh needed.

## Requirements

- Claude Code (recent version with plugin support)
- Node.js 18+ on your `PATH` (used by the plugin's hook and viewer server)
- For IDE mode: your editor's CLI on `PATH` (e.g. VS Code's `code` — install via *Shell Command: Install 'code' command in PATH* from the command palette)

## Install

From GitHub (replace `YOUR-GITHUB-USERNAME` once this repo is pushed):

```
/plugin marketplace add YOUR-GITHUB-USERNAME/claude-live-preview
/plugin install live-preview@gavbarb1-plugins
```

Or try it locally from a clone:

```
/plugin marketplace add C:\path\to\claude-live-preview
/plugin install live-preview@gavbarb1-plugins
```

Then restart Claude Code or run `/reload-plugins`.

## Usage

The plugin adds one command, `/live-preview:live` (type `/live` and autocomplete will find it):

| Command | Effect |
| --- | --- |
| `/live-preview:live on` | Turn auto mirroring on: every finished response updates the live view |
| `/live-preview:live off` | Turn auto mirroring off and stop the viewer server |
| `/live-preview:live browser` | Send the live view to your default browser |
| `/live-preview:live ide [editor]` | Send the live view to your IDE (`code` by default; e.g. `ide cursor`) |
| `/live-preview:live push` | Push the latest response to the live view on demand (works even with auto off) |
| `/live-preview:live status` | Show configuration, server state, and last capture |
| `/live-preview:live port <n>` | Change the viewer server port (default 7878) |

You can also just ask Claude in plain language ("push that to my live preview", "turn off the live view") — the skill is model-invocable.

### Browser mode

A tiny dependency-free Node server binds to `127.0.0.1:7878` (configurable) and pushes updates to the viewer page over server-sent events. The page renders GitHub-flavored markdown ([marked](https://github.com/markedjs/marked), vendored — no CDN calls), follows your light/dark preference, and shows the source project and publish time in the header. A tab is only opened when no viewer is already connected, so you won't collect duplicates.

### IDE mode

The published response is written to a stable file (`~/.claude/live-preview/live.md`) and opened in your editor, reusing the current window for VS Code-family editors (`code`, `cursor`, `windsurf`, `codium`, `code-insiders`). The file is rewritten atomically on every update, so the editor tab live-reloads. Tip: in VS Code press `Ctrl+Shift+V` (`Cmd+Shift+V` on Mac) once to get the rendered markdown preview — it also live-updates.

## How it works

- A `Stop` hook fires whenever Claude finishes responding. It reads the final assistant message from the hook payload (with a transcript-tail fallback for older Claude Code versions) and **always** captures it to `~/.claude/live-preview/captured.md` — that's what makes `push` work even when auto is off.
- If auto mode is on, the capture is promoted to `live.md` and the configured destination is refreshed (the browser viewer via `POST /notify` → SSE broadcast; the IDE simply by the file changing on disk).
- The hook never blocks Claude Code: every error path exits `0` and logs to `~/.claude/live-preview/hook.log`.

State and config live in `~/.claude/live-preview/` (respects `CLAUDE_CONFIG_DIR`). `config.json` looks like:

```json
{ "auto": true, "destination": "browser", "editor": "code", "port": 7878 }
```

## Notes and limitations

- The viewer server binds to `127.0.0.1` only and serves your own content to your own machine; raw HTML in responses is escaped, never executed.
- If several Claude Code sessions run at once, the live view shows the most recent response across all of them (the header tells you which project it came from).
- Your latest response is copied to `~/.claude/live-preview/` — the same directory tree that already stores your Claude Code transcripts. Uninstalling the plugin leaves that folder; delete it if you want.
- Troubleshooting: `/live-preview:live status` shows server state; `port <n>` fixes port collisions; `server.log` and `hook.log` in the state dir have details.

## Repo layout

```
.claude-plugin/marketplace.json     marketplace catalog (this repo is a marketplace)
plugins/live-preview/               the plugin itself
├── .claude-plugin/plugin.json      plugin manifest
├── hooks/hooks.json                Stop hook → captures/publishes each response
└── skills/live/
    ├── SKILL.md                    the /live-preview:live command
    ├── scripts/                    lib.js, hook-stop.js, live.js (CLI), server.js
    └── assets/                     viewer.html + vendored marked.min.js
```

## License

MIT — see [LICENSE](LICENSE). Bundles [marked](https://github.com/markedjs/marked) (MIT).
