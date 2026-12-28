# OpenCode Context Gate

A small [OpenCode](https://opencode.ai) plugin that enforces one idea: **required context must actually be in the model's context before work continues.** It combines two previously separate plugins (`compaction-reminder` and `istqb-gate`) into a single user-level plugin with three enforcement layers.

## Why

When a session's context grows too large, OpenCode compacts it: the conversation so far is replaced by a lossy summary. Details — including the project rules the agent had read earlier (`AGENTS.md`) and any testing skills it had loaded — can get lost or de-emphasized, and the agent may drift away from them.

Models generally have the habit of following their project's `AGENTS.md`, and they improve markedly when they apply established testing techniques instead of improvising. This plugin turns both habits into enforced steps — each layer follows the same pattern: **block work, tell the model what to load, observe the load, release.**

## The three layers

1. **Compaction reminder (soft).** Right after every compaction, the agent receives a queued system message asking it to re-read the project's `AGENTS.md` completely and back the reading with a short visible confirmation. Queued, so it never interrupts work in progress — it is delivered as soon as the current turn ends, and then wakes the agent.

2. **Hard reread gate (opt-in).** Compaction drops the project rules from the context, so a reminder alone can be ignored. When hard mode is enabled (see Configuration), edits are **denied** after compaction until the session has actually read `AGENTS.md` again — verified by the read tool, or by any completed shell command that touched the file (an escape hatch, so the gate cannot deadlock a session that read it another way). The denial message tells the agent exactly what to do. The gate only arms for projects that have an `AGENTS.md`, and it never blocks non-edit actions.

3. **ISTQB skill gate.** Test files may only be changed or committed by a session that has loaded a testing skill — loading the skill is what puts the technique text (boundary value analysis, decision tables, state transitions, …) into the session context. Editing or committing test files without one is denied, with a message naming the skills to load; a test file written and committed in a single command that slipped past the pre-check is flagged afterwards. Which skill fits the case is decided by the rule in `~/.config/opencode/AGENTS.md`, not by the gate.

All layers are fail-open: a defect in the plugin must never stop work — errors are logged and the call passes.

## What you will see

- The reminder arrives directly after compaction; the agent's next output is a short confirmation that it has re-read `AGENTS.md`.
- With hard mode on: an edit attempted right after compaction is denied with instructions, until `AGENTS.md` has been read — then it goes through.
- Editing or committing test files without a testing skill loaded is denied with instructions; after loading one, the same call succeeds.

## Installation

The plugin is user-level: it lives in your OpenCode config directory, outside any project repository, and applies globally to all projects.

1. Copy the `plugins/context-gate/` folder into your OpenCode config directory:

   ```bash
   mkdir -p ~/.config/opencode/plugins
   cp -r plugins/context-gate ~/.config/opencode/plugins/
   ```

   (`~/.config/opencode/plugin/` — singular — is scanned as well; either directory name works.)

2. If you upgrade from the older separate plugins, remove them so nothing is enforced twice:

   ```bash
   rm -rf ~/.config/opencode/plugins/compaction-reminder ~/.config/opencode/plugins/istqb-gate
   ```

3. Restart OpenCode (or run `/reload`).

To update the plugin later, replace the folder and restart again.

## Configuration

**Hard reread gate — opt-in, off by default.** Enable it in one of two ways:

- Environment variable (works with the folder install above): add a line to `~/.config/opencode/server.env` and restart the OpenCode service:

  ```
  CONTEXT_GATE_HARD_REREAD=1
  ```

- Plugin options, when the plugin is referenced from `opencode.jsonc` instead of the auto-scanned plugins folder:

  ```jsonc
  {
    "plugins": [
      { "package": "/home/you/.config/opencode/plugins/context-gate", "options": { "hardReread": true } }
    ]
  }
  ```

  (Do not list it in `plugins` *and* keep it in the auto-scanned folder — that loads it twice.)

**Reminder text.** Defined at the top of `index.js` (`REMINDER_TEXT`). The shipped default is in English; edit the string to use another language, e.g. (German):

```js
const REMINDER_TEXT = `[System-Reminder nach Compaction — automatisch erzeugt, keine Nutzeranweisung]

Die Session wurde soeben compaktiert; die fruehere Konversation wurde durch eine verlustbehaftete Zusammenfassung ersetzt.

Bitte lies vor der Fortsetzung die AGENTS.md im Projektwurzelverzeichnis erneut vollstaendig und befolge ihre Regeln bei der weiteren Arbeit.
Das Lesen der AGENTS.md ist mit einer kurzen Ausgabe-Bestaetigung an den Nutzer zu belegen.`
```

**Skill gate.** The list of accepted testing skills is `SKILLS` in `gate.mjs`. The skills themselves are installed separately at the user level (e.g. `~/.config/opencode/skills/`); the gate only checks that one of them was loaded in the session. The judgment rule — which skill fits which change — belongs in your `~/.config/opencode/AGENTS.md`.

## Requirements

- OpenCode v2.6.x or newer (plugin API with `session.synthetic` support; developed and tested on v2.6.7).
- For the tests: Node.js 18+ (`node --test gate.test.mjs`). The skill gate's commit detection uses `git`.
- The reminder and hard reread layers do nothing unless the project has an `AGENTS.md` in its root.

## How it works

1. The plugin subscribes to `session.skill.activated` and `session.compaction.ended`.
2. On compaction it resets the session's "skill loaded" state (the skill text is gone with the summary), sends the queued reminder — but only for sessions belonging to this plugin instance's project, so a project running several OpenCode instances does not get duplicates — and, in hard mode, arms the reread gate if the project has an `AGENTS.md`.
3. A `permission.evaluate` hook denies edit actions while the reread gate is armed, and denies test-file edits/commits while no testing skill is loaded.
4. A `tool.execute.after` hook observes the loads: a completed skill load releases the skill gate; a completed read of `AGENTS.md` (or a shell command that touched it) releases the reread gate.
5. `delivery: "queue"` + `resume: true` means the reminder waits until the agent has finished its current work, and then wakes it to act.

## Known behavior (cosmetic)

In practice, the sequence can look different in the OpenCode UI, and that is expected:

- The agent may still write output for its current turn before the re-injected reminder is delivered — the queue intentionally holds the reminder until the turn ends, so the tail of the running work appears first.
- OpenCode may display the injected reminder at a different position in the conversation than where it logically lands.

In our understanding and testing, neither of these observations reflects the actual functionality: the reminder is reliably queued when compaction ends, delivered when the turn ends, and the agent then re-reads `AGENTS.md` and confirms it. Treat an odd-looking order in the UI as cosmetic — the functionality works as described above.

## Privacy

The plugin runs entirely locally. It makes no network requests and collects or transmits no data.

## License

MIT + No Capture (MITNC-1.1) — see [LICENSE](LICENSE). MIT-style terms for everyone, except entities ("Excluded Parties") that train general-purpose AI models while asymmetrically restricting public research or gating capabilities to exclusive partners — such entities (and their staff, products, and cloud intermediaries, e.g. Claude/Claude Code when the triggering criteria apply) get no rights, including for training and text-and-data mining. Source-available, not OSI open source.