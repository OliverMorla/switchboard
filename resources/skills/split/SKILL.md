---
name: split
description: Split a task into pieces that other agents can do in parallel, write a complete hand-off prompt for each, and (inside Switchboard) open one line per piece with the right agent, model and effort, each prompt already dropped in. Use when the user types /split or $split followed by a task, or asks to "split this up", "parallelize this", "farm this out to other agents" or "run these at the same time".
---

# split: do one task faster with several agents at once

The user typed `/split <task>` (maybe with flags, below). Your job is to be the **lead**: work out which parts can run at the same time without stepping on each other, write each part up so another agent can do it cold, launch them, and bring the results together.

## Flags the user may add

- `--agents codex,claude,opencode` which agents to use (default: whatever fits each piece; ask `sb agents` what exists)
- `--model <name>` / `--effort <low|medium|high|xhigh|max>` for every piece, or per piece in words ("ui on sonnet, the API on opus high")
- `--worktrees` give every piece its own git worktree (always do this when pieces edit files near each other)
- `--plan` (or "just the prompts") write the prompts, don't launch anything
- `--max N` at most N pieces (default: as few as make sense, never more than 8)

## 1. Understand before cutting

Read enough of the code to know where the work lands: the files, the modules, the tests. A split made from the task text alone puts two agents in the same file. If the task is small, or every step depends on the one before, say so and don't split: one agent is faster than several that wait on each other.

## 2. Cut along file ownership

Good pieces:

- **own different files or folders.** Write down, for each piece, which paths it may change and which it must not touch.
- **agree on contracts first.** If pieces meet at an interface (a type, an API route, a component's props), you (the lead) write that contract now, or put it word for word in every prompt that uses it.
- **can each be checked on their own:** a test to run, a command, a screen to look at.
- **keep the integration for you:** wiring the pieces together, shared config, the lockfile, migrations and anything that touches every piece stays with the lead.

Typical cuts: backend / frontend / tests; one feature per package of a monorepo; one route or screen each; research or a spike next to the implementation; a reviewer that reads the others' diffs at the end.

Pick the agent and effort per piece: hard reasoning or wide refactors to the strongest model at high effort; mechanical or well-specified work to a faster model at medium or low effort. Name a model only when the user named one or it's an alias you know the agent takes (Claude Code: `opus`, `sonnet`, `haiku`). Otherwise leave it out so the agent uses its own default.

## 3. Write each prompt so it stands alone

The other agent sees **nothing** of this conversation. Each prompt has:

1. **Goal:** one or two sentences, and why it matters.
2. **Context:** the project, the stack, the relevant files and what they do, decisions already made, the contract it must follow (pasted in full).
3. **Scope:** the paths it owns; the paths it must not change; "other agents are working on X and Y at the same time".
4. **Steps or acceptance criteria:** what done looks like, including the exact checks to run (`npm test -- auth`, `cargo test -p launcher`…) and that it must actually run them.
5. **Rules:** don't commit or push unless told to; don't install new dependencies without saying why; ask (stop and say so) rather than guess when something is ambiguous; follow the repo's AGENTS.md / CLAUDE.md.
6. **Report back:** end with a short summary: what changed (files), what was checked and how, anything left or uncertain. Inside Switchboard: `sb send <lead call sign> "<summary>"` when done (your call sign is `$SWITCHBOARD_NAME`).

Be generous: a prompt of 30–80 lines is normal. Leave out secrets, tokens and anything the user marked private.

## 4. Launch (inside Switchboard) or hand over the prompts

Check first: `sb hub` exits 0 when Switchboard is running. Then write the plan as JSON (keep a copy in `~/.agents/splits/<yyyy-mm-dd-hhmm>-<slug>.json`):

```json
{
  "project": "space-game",
  "tasks": [
    { "name": "api", "title": "Launch API", "agent": "codex", "effort": "high", "worktree": "split/api", "prompt": "…" },
    { "name": "ui", "title": "Settings screen", "agent": "claude", "model": "sonnet", "effort": "medium", "worktree": "split/ui", "prompt": "…" }
  ]
}
```

```sh
sb split ~/.agents/splits/2026-11-29-1730-launcher.json --dry-run   # checks agents, projects, flags, and shows the memory left
sb split ~/.agents/splits/2026-11-29-1730-launcher.json             # opens every line with its prompt
```

(The `switchboard_split` MCP tool takes the same plan.) `name` becomes the line's call sign; `worktree` is a branch name, and the line opens in `<repo>/.worktrees/<branch>`, made if needed. Pieces without a worktree share the project folder, so give those strictly separate files.

Show the user the table `sb split` prints. If they passed `--plan`, or Switchboard isn't running, print each prompt in its own fenced block instead, headed with the agent, model and effort to start it with, ready to paste into another terminal.

## 5. While they work, and after

- Do your own piece (contracts, integration) meanwhile. `sb peers` shows what each line is doing and which files it changed; `sb read <name>` shows its screen; `sb wait <name> --timeout 1800` blocks until it's done.
- Answer their questions (`sb send <name> …`). Don't approve anything destructive on their lines for them.
- When all are done: read each summary, review the diffs (`git -C <worktree> diff`), run the full checks yourself, and merge the worktree branches into the main line of work one at a time, resolving conflicts. Report to the user: what each piece did, what you verified, what's left. Merging, committing and pushing still follow the user's rules: ask when they haven't said.
