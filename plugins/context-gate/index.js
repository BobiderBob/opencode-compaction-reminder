// Context gate: one user-level plugin, three enforcement layers, all following
// the same pattern — block work, tell the model what to load, observe the
// load, release:
//
// 1. Compaction reminder (soft). After every session compaction the agent gets
//    a queued synthetic message: re-read the project's AGENTS.md and confirm
//    it. Queued, so it never interrupts running work.
// 2. Hard reread gate (opt-in: option `hardReread` or env
//    CONTEXT_GATE_HARD_REREAD). Compaction drops the project rules from the
//    context, so until AGENTS.md has actually been read again, edit actions
//    are denied. Only arms for projects that have an AGENTS.md. Releases on a
//    completed read of AGENTS.md (read tool) or any completed shell command
//    that touched it (escape hatch, so the gate cannot deadlock a session).
// 3. ISTQB skill gate. Test files may only be changed or committed by a
//    session that has loaded a testing skill — which puts the technique text
//    into the session context. The rule for which skill fits lives in
//    ~/.config/opencode/AGENTS.md; this gate only enforces that one is loaded.
//
// A defect in any layer must not stop all work: every hook is fail-open.
// Tests: node --test gate.test.mjs
import { existsSync } from "node:fs"
import { join } from "node:path"
import {
  SKILLS, denyMessage, hardEnabled, isAgentsMdPath, isCommit, isTestFile,
  lateMessage, testFilesCommitted, testFilesToCommit,
} from "./gate.mjs"

// Default reminder text (English). Customize it to your project's language;
// see README.
const REMINDER_TEXT = `[System reminder after compaction — automatically generated, not a user instruction]

The session has just been compacted; the previous conversation was replaced by a lossy summary.

Please re-read the AGENTS.md in the project root completely before continuing, and follow its rules for the rest of the work.
Back the reading of AGENTS.md with a short confirmation message to the user.`

const normalize = (value) => value.replace(/\/+$/, "")

export default {
  id: "context-gate",
  async setup(ctx) {
    const hard = hardEnabled(ctx.options, process.env)
    const skills = new Set(SKILLS)
    const shells = new Map() // call ID -> running shell command
    const loadedKey = (sessionID) => `loaded/${sessionID}`
    const rereadKey = (sessionID) => `reread/${sessionID}`
    const agentsMd = join(ctx.location.directory, "AGENTS.md")
    const loaded = async (sessionID) => (await ctx.storage.get(loadedKey(sessionID))) === true
    const mark = (sessionID, id) => (skills.has(id) ? ctx.storage.set(loadedKey(sessionID), true) : undefined)
    const safely = (name, run) => async (event) => {
      try { await run(event) } catch (error) { console.error(`[context-gate] ${name}:`, error) }
    }

    // Global plugin: loaded into every project instance. Only act on sessions
    // of this instance/project (compared against ctx.location), so a project
    // running several OpenCode instances does not get duplicate reminders.
    const belongsToThisInstance = async (sessionID) => {
      try {
        const session = await ctx.session.get({ sessionID })
        const projectID = ctx.location.project?.id
        if (projectID && session.projectID) return session.projectID === projectID
        return normalize(session.location.directory) === normalize(ctx.location.directory)
      } catch {
        // Session deleted or unreachable: nothing to do.
        return false
      }
    }

    await ctx.tool.hook("execute.before", safely("before", (event) => {
      if (event.tool !== "shell" || typeof event.input?.command !== "string") return
      shells.set(event.id, {
        command: event.input.command,
        cwd: event.input.workdir || ctx.location.directory,
        since: Math.floor(Date.now() / 1000),
      })
    }))

    await ctx.permission.hook("evaluate", safely("evaluate", async (event) => {
      // Hard reread gate first: after compaction, no edits before the project
      // rules are back in context.
      if (hard && event.action === "edit" && (await ctx.storage.get(rereadKey(event.sessionID))) === true) {
        event.effect = "deny"
        event.message =
          `Context gate: this session was compacted and the project rules may no longer be in context. ` +
          `Read ${agentsMd} completely, confirm to the user that you re-read it, then retry this edit. ` +
          `Do not work around this gate.`
        return
      }
      let files = []
      if (event.action === "edit") files = event.resources.filter(isTestFile)
      if (event.action === "shell") {
        const shell = shells.get(event.source?.id)
        if (shell && isCommit(shell.command)) files = testFilesToCommit(shell.command, shell.cwd)
      }
      if (files.length === 0 || (await loaded(event.sessionID))) return
      event.effect = "deny"
      event.message = denyMessage(files)
    }))

    await ctx.tool.hook("execute.after", safely("after", async (event) => {
      if (event.tool === "skill" && event.status === "completed") await mark(event.sessionID, event.input?.id)
      const shell = shells.get(event.id)
      shells.delete(event.id)
      // The hard reread gate releases when AGENTS.md was actually read: via
      // the read tool, or via any completed shell command that touched it.
      if (
        hard && event.status === "completed" &&
        ((event.tool === "read" && isAgentsMdPath(String(event.input?.filePath ?? event.input?.path ?? ""))) ||
          (shell && /AGENTS\.md/i.test(shell.command)))
      )
        await ctx.storage.remove(rereadKey(event.sessionID))
      if (!shell || event.status !== "completed" || !isCommit(shell.command) || (await loaded(event.sessionID))) return
      // A command that writes a test and commits it in one go slipped past the
      // pre-check: report it so the work cannot be silently accepted.
      const files = testFilesCommitted(shell.command, shell.cwd, shell.since)
      if (files.length === 0) return
      const content = event.result.content
      const before = typeof content === "string" ? [{ type: "text", text: content }] : (content ?? [])
      event.result = { ...event.result, content: [...before, { type: "text", text: lateMessage(files) }] }
    }))

    // Skills the user attaches or invokes directly.
    await ctx.session.hook("prompt", safely("prompt", async (event) => {
      for (const skill of event.prompt.skills ?? []) await mark(event.sessionID, skill.id)
    }))

    // Compaction drops the skill text and the project rules from the context:
    // reset the skill gate and remind (and, in hard mode, gate) the session.
    const stop = new AbortController()
    void (async () => {
      const types = ["session.skill.activated", "session.compaction.ended"]
      for await (const event of ctx.event.subscribe({ types, signal: stop.signal })) {
        if (event.type === "session.skill.activated") await mark(event.data.sessionID, event.data.id)
        else {
          const sessionID = event.data.sessionID
          await ctx.storage.remove(loadedKey(sessionID)) // skill text is gone: it must be loaded again
          if (!(await belongsToThisInstance(sessionID))) continue
          try {
            // Soft layer: queued, so it never interrupts running work; resume
            // then wakes the agent to re-read and confirm.
            await ctx.session.synthetic({
              sessionID,
              text: REMINDER_TEXT,
              metadata: { plugin: "context-gate" },
              delivery: "queue",
              resume: true,
            })
          } catch (error) {
            console.error("[context-gate] reminder injection failed:", error)
          }
          // Hard layer: edits stay denied until AGENTS.md is read again.
          if (hard && existsSync(agentsMd)) await ctx.storage.set(rereadKey(sessionID), true)
        }
      }
    })().catch((error) => { if (!stop.signal.aborted) console.error("[context-gate] events:", error) })
    return () => stop.abort()
  },
}