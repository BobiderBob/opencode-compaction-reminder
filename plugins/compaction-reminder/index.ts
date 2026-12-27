// OpenCode Compaction Reminder Plugin
//
// User-level plugin: install it OUTSIDE any project repository (see README),
// so it applies globally to every project on this machine.
//
// The plugin is generic: after every session compaction it injects a short
// reminder telling the agent to re-read the project's AGENTS.md. It works for
// ALL projects — each project is reminded to follow its own AGENTS.md, without
// any project-specific rules baked into the plugin.
//
// Since a global plugin is loaded into EVERY project instance, the plugin
// filters: it only reminds sessions that belong to its own instance/project
// (compared against ctx.location). Each project therefore gets exactly one
// reminder — no duplicates across instances.
//
// resume: true + delivery: "queue" => the synthetic message waits until the
// agent has finished its current work, and THEN wakes the agent. The reminder
// requires the agent to back the (re-)reading of AGENTS.md with a short
// visible confirmation message to the user. Running work is NOT interrupted
// (queue delivers only after the turn ends).

import { Plugin } from "@opencode/plugin"

// Default reminder text (German — matching the project this plugin was built
// for). Customize it to your project's language; see README.
const REMINDER_TEXT = `[System-Reminder nach Compaction — automatisch erzeugt, keine Nutzeranweisung]

Die Session wurde soeben compaktiert; die fruehere Konversation wurde durch eine verlustbehaftete Zusammenfassung ersetzt.

Bitte lies vor der Fortsetzung die AGENTS.md im Projektwurzelverzeichnis erneut vollstaendig und befolge ihre Regeln bei der weiteren Arbeit.
Das Lesen der AGENTS.md ist mit einer kurzen Ausgabe-Bestaetigung an den Nutzer zu belegen.`

const normalize = (value: string) => value.replace(/\/+$/, "")

export default Plugin.define({
  id: "compaction-reminder",
  async setup(ctx) {
    const controller = new AbortController()

    // Global plugin: loaded into every project instance. Only remind sessions
    // of this instance/project, so each project gets exactly one reminder
    // (no duplicates across instances).
    const belongsToThisInstance = async (sessionID: string) => {
      try {
        const session = await ctx.session.get({ sessionID })
        const projectID = ctx.location.project?.id
        if (projectID && session.projectID) return session.projectID === projectID
        return normalize(session.location.directory) === normalize(ctx.location.directory)
      } catch {
        // Session deleted or unreachable: nothing to remind.
        return false
      }
    }

    void (async () => {
      try {
        for await (const event of ctx.event.subscribe({
          types: ["session.compaction.ended"],
          signal: controller.signal,
        })) {
          const sessionID = (event.data as { sessionID?: string } | undefined)?.sessionID
          if (!sessionID) continue
          if (!(await belongsToThisInstance(sessionID))) continue
          try {
            await ctx.session.synthetic({
              sessionID,
              text: REMINDER_TEXT,
              metadata: { plugin: "compaction-reminder" },
              // Wake the agent, but do not interrupt it: queue delivers only
              // after the current turn ends; resume:true then starts the agent
              // so it re-reads AGENTS.md and sends the confirmation as a
              // visible output message.
              delivery: "queue",
              resume: true,
            })
          } catch (error) {
            console.error("[compaction-reminder] Injection failed:", error)
          }
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          console.error("[compaction-reminder] Event stream failed:", error)
        }
      }
    })()

    return () => controller.abort()
  },
})
