---
name: live
description: Control the live-preview response mirror. Use when the user wants to push the latest response to the live view (the default action when run bare), toggle automatic mirroring (auto on/off), switch the live view target between browser and IDE, check live-preview status, change the viewer port, or set how many past responses stay browsable (history).
argument-hint: "[push] | auto on|off | target browser|ide [editor] | status | port <number> | history <number>"
allowed-tools: Bash(node ${CLAUDE_SKILL_DIR}/scripts/live.js *), Bash(node "${CLAUDE_SKILL_DIR}/scripts/live.js" *)
---

## Result

!`node "${CLAUDE_SKILL_DIR}/scripts/live.js" $ARGUMENTS`

## Your task

The live-preview command has already been executed; its output is shown under "Result" above.

- Relay the result to the user in one or two short sentences. Keep URLs and file paths intact.
- If the result reports an error, briefly explain the likely cause and how to fix it.
- If the result looks like a shell failure (for example, `node` not being found) instead of live-preview output, tell the user that live-preview requires Node.js 18 or later on their PATH.
- Only if the command did not run at all, run it yourself with: `node "${CLAUDE_SKILL_DIR}/scripts/live.js" $ARGUMENTS`
