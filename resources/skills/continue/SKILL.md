---
name: continue
description: Hand the current work to another agent line in Switchboard, e.g. "/continue @codex" or "$continue codex". Writes a handoff brief, opens or reuses that agent's line in the same project and sends it the brief. Use when the user types /continue or $continue, asks to "continue in codex/claude/…", or you are close to a usage limit inside a Switchboard line.
---

# continue: hand this work to another Switchboard line

This works only inside a Switchboard line (the `SWITCHBOARD_SESSION` variable is set). If it isn't, say so and offer the `handoff` skill instead.

1. **Who takes over.** The name after `@` (or the first word) is the target's call sign: `codex`, `claude`, `codex-2`, `atlas`. If none was given, run `sb lines` and ask which one.
2. **Write the brief.** Write a short handoff brief the way the `handoff` skill does, to `~/.agents/handoffs/<yyyy-mm-dd-hhmm>-<slug>.md`: the goal in one line, what's done and verified, what's in progress, the files you changed, the next step, and anything that still needs the user's OK. Keep secrets out of it.
3. **Hand over.** Run:

   ```sh
   sb continue <name> --brief <path-to-brief>
   ```

   If `sb` isn't on PATH, run `node "$SWITCHBOARD_CLI" continue <name> --brief <path>`.

4. **Stop.** Tell the user in one line who took over, then stop working on this task. Don't keep editing files the other agent now owns.

Other things `sb` can do from a line: `sb send <name> <message>` messages another line, `sb status <text>` shows what you're doing, `sb shot <image> -m <caption>` attaches a screenshot to your line (no file captures the screen).
