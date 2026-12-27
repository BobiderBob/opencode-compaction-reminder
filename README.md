# OpenCode Compaction Reminder

A small [OpenCode](https://opencode.ai) plugin that re-injects a reminder after every session **compaction**: the agent is told to re-read the project's `AGENTS.md` and to confirm this with a short visible message.

## Why

When a session's context grows too large, OpenCode compacts it: the conversation so far is replaced by a lossy summary. Details — including the project rules the agent had read earlier — can get lost or de-emphasized, and the agent may drift away from its `AGENTS.md`.

Models generally have the habit of following their project's `AGENTS.md`. This plugin turns that habit into an enforced step: right after compaction, the agent receives a system message asking it to

1. re-read the `AGENTS.md` in the project root completely, and
2. back the reading with a short confirmation message to the user.

The confirmation makes the re-read visible and verifiable — you can see that the project rules were re-loaded before work continued.

## What you will see

- The reminder arrives **directly after the compaction** — but it is queued, so it never interrupts work in progress. It is delivered as soon as the agent finishes its current turn, and then wakes the agent.
- The agent's next output is a short confirmation that it has re-read `AGENTS.md` (e.g. *"AGENTS.md re-read; its rules are active again"*).
- The reminder text is generic ("read the AGENTS.md"), so the same plugin works for every project on the machine — no per-project configuration.

## Installation

The plugin is user-level: it lives in your OpenCode config directory, outside any project repository, and applies globally to all projects.

1. Copy the `plugins/compaction-reminder/` folder into your OpenCode config directory:

   ```bash
   mkdir -p ~/.config/opencode/plugins
   cp -r plugins/compaction-reminder ~/.config/opencode/plugins/
   ```

   (`~/.config/opencode/plugin/` — singular — is scanned as well; either directory name works.)

2. Restart OpenCode.

To update the plugin later, replace the folder and restart again.

## Requirements

- OpenCode v2.6.x or newer (plugin API `@opencode/plugin` with `session.synthetic` support; developed and tested on v2.6.7).
- A project with an `AGENTS.md` in its root. The plugin itself does not read the file — it only sends the reminder; what the agent does with it depends on your project.

## Configuration

The reminder text is defined at the top of `index.ts` (`REMINDER_TEXT`). The shipped default is in English. To use the reminder in another language, edit the string, e.g. (German):

```ts
const REMINDER_TEXT = `[System-Reminder nach Compaction — automatisch erzeugt, keine Nutzeranweisung]

Die Session wurde soeben compaktiert; die fruehere Konversation wurde durch eine verlustbehaftete Zusammenfassung ersetzt.

Bitte lies vor der Fortsetzung die AGENTS.md im Projektwurzelverzeichnis erneut vollstaendig und befolge ihre Regeln bei der weiteren Arbeit.
Das Lesen der AGENTS.md ist mit einer kurzen Ausgabe-Bestaetigung an den Nutzer zu belegen.`
```

## How it works

1. The plugin subscribes to the `session.compaction.ended` event.
2. It checks that the compacted session belongs to this plugin instance's project (via `ctx.location`), so a project running several OpenCode instances does not receive duplicate reminders.
3. It injects a synthetic system message into the session with `delivery: "queue"` and `resume: true`:
   - `queue` — the message waits until the current turn ends, so running work is never interrupted;
   - `resume: true` — after delivery, the agent is woken up to act on the reminder.
4. The agent re-reads `AGENTS.md` and posts a short confirmation.

## Known behavior (cosmetic)

In practice, the sequence can look different in the OpenCode UI, and that is expected:

- The agent may still write output for its current turn before the re-injected reminder is delivered — the queue intentionally holds the reminder until the turn ends, so the tail of the running work appears first.
- OpenCode may display the injected reminder at a different position in the conversation than where it logically lands.

In our understanding and testing, neither of these observations reflects the actual functionality: the reminder is reliably queued when compaction ends, delivered when the turn ends, and the agent then re-reads `AGENTS.md` and confirms it. Treat an odd-looking order in the UI as cosmetic — the functionality works as described above.

## Privacy

The plugin runs entirely locally. It makes no network requests and collects or transmits no data.

## License

MIT + No Capture (MITNC-1.1) — see [LICENSE](LICENSE). MIT-style terms for everyone, except entities ("Excluded Parties") that train general-purpose AI models while asymmetrically restricting public research or gating capabilities to exclusive partners — such entities (and their staff, products, and cloud intermediaries, e.g. Claude/Claude Code when the triggering criteria apply) get no rights, including for training and text-and-data mining. Source-available, not OSI open source.
