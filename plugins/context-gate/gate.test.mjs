// Technique: equivalence partitioning for paths, a decision table for commits
// (rules in the comments), scenarios for the plugin's session state.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { after, test } from "node:test"
import { SKILLS, commitDirs, hardEnabled, isAgentsMdPath, isCommit, isTestFile, testFilesToCommit } from "./gate.mjs"
import plugin from "./index.js"

const base = mkdtempSync(join(tmpdir(), "context-gate-"))
after(() => rmSync(base, { recursive: true, force: true }))
let n = 0
const put = (dir, files) => { for (const f of files) { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), `${++n}\n`) } }
const git = (dir, ...a) => execFileSync("git", ["-C", dir, ...a], { stdio: "pipe" })
function repo({ staged = [], dirty = [] } = {}) {
  const dir = join(base, `r${++n}`); mkdirSync(dir)
  git(dir, "init", "-q"); git(dir, "config", "user.name", "t"); git(dir, "config", "user.email", "t@example.invalid")
  put(dir, ["a.js"]); git(dir, "add", "-A"); git(dir, "commit", "-qm", "init")
  put(dir, staged); if (staged.length) git(dir, "add", ...staged)
  put(dir, dirty)
  return dir
}

for (const p of ["test/image-gate.sh", "backend/tests/test_chess.py", "src/a.test.ts", "a.spec.js", "x/__tests__/a.js", "e2e/login.ts",
  "test_a.py", "pkg/a_test.go", "src/ChessTest.java", "GameTests.cs", "conftest.py", "test/fixtures/a.yml", "/abs/repo/test/a.sh"])
  test(`test file: ${p}`, () => assert.equal(isTestFile(p), true))
for (const p of ["src/a.js", "latest/a.js", "contest.py", "src/attest.go", "openspec/specs/a.yaml", "test/README.md", "docs/test-plan.md",
  "node_modules/x/test/a.js", "sim/tests/obj/x.props", "src/Latest.cs", "test"])
  test(`no test file: ${p}`, () => assert.equal(isTestFile(p), false))

for (const c of ["git commit -m x", "cd a && git commit -m x", "git -C /r commit", "git -c user.name=x -C '/a b' commit -qF -", "x; /usr/bin/git commit", "(git commit)", "git add -A\ngit commit -m y", "A=1 git commit --amend"])
  test(`commit: ${JSON.stringify(c)}`, () => assert.equal(isCommit(c), true))
for (const c of ["git status", "git log --grep commit", "git commit-tree x", "git show commit", "legit commit", "git push"])
  test(`no commit: ${c}`, () => assert.equal(isCommit(c), false))

test("commit directories follow cd, variables, and -C", () => {
  const d = repo(); mkdirSync(join(d, "sub dir"))
  assert.deepEqual(commitDirs(`cd ${d} && git commit`, "/"), ["/", d])
  assert.deepEqual(commitDirs(`WT=${d}; cd "$WT" && git commit`, "/"), ["/", d])
  assert.deepEqual(commitDirs(`git -C 'sub dir' commit`, d), [d, join(d, "sub dir")])
})

// Commit contents: staged / unstaged test file x how the command selects files.
const sel = (name, state, command, want) => test(`commit content: ${name}`, () => assert.deepEqual(testFilesToCommit(command, repo(state)).sort(), want))
sel("R1 staged test", { staged: ["test/a.sh"] }, "git commit -m x", ["test/a.sh"])
sel("R2 staged code only", { staged: ["b.js"] }, "git commit -m x", [])
sel("R3 unstaged test stays out", { staged: ["b.js"], dirty: ["test/a.sh"] }, "git commit -m x", [])
sel("R4 unstaged test, add -A", { dirty: ["test/a.sh"] }, "git add -A && git commit -m x", ["test/a.sh"])
sel("R5 unstaged test, commit -am", { dirty: ["test/a.sh"] }, "git commit -am x", ["test/a.sh"])
sel("R6 unstaged test, add of its directory", { dirty: ["test/a.sh"] }, "git add test/ && git commit -m x", ["test/a.sh"])
sel("R7 unstaged test, add of other file", { dirty: ["test/a.sh", "b.js"] }, "git add b.js && git commit -m x", [])
sel("R8 unstaged test named after --", { dirty: ["test/a.sh"] }, "git commit -m x -- test/a.sh", ["test/a.sh"])
sel("R9 test file that the command itself creates", {}, "echo 1 > test/n.sh; git add test/n.sh; git commit -m x", ["test/n.sh"])
sel("R10 running tests is not committing them", { staged: ["b.js"] }, "bash test/a.sh && git commit -m x", [])
sel("R11 the letter a in a message is no -a", { staged: ["b.js"], dirty: ["test/a.sh"] }, "git commit -m 'fix -a flag'", [])

// The plugin with a stand-in for OpenCode. `options` are the plugin options;
// `sessionDirectory` is what ctx.session.get reports for the session (the
// default is the plugin's own directory, i.e. the session belongs to it).
async function start(directory, { options = {}, sessionDirectory } = {}) {
  const hooks = {}, store = new Map(), queue = []; let wake = () => {}
  const hook = (d) => async (name, run) => { hooks[`${d}.${name}`] = run }
  const synthetic = []
  await plugin.setup({
    location: { directory }, options, tool: { hook: hook("tool") }, permission: { hook: hook("permission") },
    session: {
      hook: hook("session"),
      get: async () => ({ location: { directory: sessionDirectory ?? directory } }),
      synthetic: async (input) => { synthetic.push(input) },
    },
    storage: { get: async (k) => store.get(k), set: async (k, v) => void store.set(k, v), remove: async (k) => void store.delete(k) },
    event: { async *subscribe() { for (;;) { while (queue.length) yield queue.shift(); await new Promise((r) => { wake = r }) } } },
  })
  let id = 0
  const evaluate = async (e) => { const ev = { effect: "allow", ...e }; await hooks["permission.evaluate"](ev); return ev }
  return {
    directory,
    synthetic,
    edit: (sessionID, path) => evaluate({ sessionID, action: "edit", resources: [path] }),
    read: (sessionID, filePath) => hooks["tool.execute.after"]({ tool: "read", id: `r${++id}`, sessionID, status: "completed", input: { filePath }, result: {} }),
    skill: (sessionID, sid, status = "completed") => hooks["tool.execute.after"]({ tool: "skill", id: `s${++id}`, sessionID, status, input: { id: sid }, result: {} }),
    attach: (sessionID, sid) => hooks["session.prompt"]({ sessionID, prompt: { text: "", skills: [{ id: sid }] } }),
    emit: async (type, data) => { queue.push({ type, data }); wake(); await new Promise((r) => setTimeout(r, 10)) },
    async shell(sessionID, command, run = () => {}) {
      const call = { tool: "shell", id: `c${++id}`, sessionID, input: { command } }
      await hooks["tool.execute.before"](call)
      const ev = await evaluate({ sessionID, action: "shell", resources: [command], source: { type: "tool", id: call.id } })
      if (ev.effect === "deny") return ev
      run()
      const done = { ...call, status: "completed", result: { content: [{ type: "text", text: "out" }] } }
      await hooks["tool.execute.after"](done)
      return { ...ev, text: done.result.content.map((c) => c.text).join("\n") }
    },
  }
}

test("editing a test needs a testing skill, other files do not", async () => {
  const g = await start(repo())
  const denied = await g.edit("s1", "test/a.sh")
  assert.equal(denied.effect, "deny"); assert.match(denied.message, /test-design/); assert.match(denied.message, /test\/a\.sh/)
  assert.equal((await g.edit("s1", "src/a.js")).effect, "allow")
})
test("a loaded skill opens the gate for its own session only", async () => {
  const g = await start(repo())
  await g.skill("s1", "decision-table-testing")
  assert.equal((await g.edit("s1", "test/a.sh")).effect, "allow")
  assert.equal((await g.edit("s2", "test/a.sh")).effect, "deny")
})
test("an unrelated skill or a failed load does not open the gate", async () => {
  const g = await start(repo())
  await g.skill("s1", "ce-plan"); await g.skill("s1", "test-design", "error")
  assert.equal((await g.edit("s1", "test/a.sh")).effect, "deny")
})
test("a skill the user attaches or invokes counts", async () => {
  const g = await start(repo())
  await g.attach("s1", "test-design"); await g.emit("session.skill.activated", { sessionID: "s2", id: "test-design" })
  assert.equal((await g.edit("s1", "test/a.sh")).effect, "allow"); assert.equal((await g.edit("s2", "test/a.sh")).effect, "allow")
})
test("after compaction the skill must be loaded again", async () => {
  const g = await start(repo())
  await g.skill("s1", "test-design"); await g.emit("session.compaction.ended", { sessionID: "s1" })
  assert.equal((await g.edit("s1", "test/a.sh")).effect, "deny")
  await g.skill("s1", "test-design"); assert.equal((await g.edit("s1", "test/a.sh")).effect, "allow")
})
test("committing a test needs a testing skill", async () => {
  const g = await start(repo({ staged: ["test/a.sh"] }))
  assert.equal((await g.shell("s1", "git commit -m x")).effect, "deny")
  assert.equal((await g.shell("s1", "git status")).effect, "allow")
  await g.skill("s1", "test-design"); assert.equal((await g.shell("s1", "git commit -m x")).effect, "allow")
})
test("a test written and committed in one command is reported afterwards", async () => {
  const d = repo(), g = await start(d)
  const write = () => { put(d, ["test/late.sh"]); git(d, "add", "-A"); git(d, "commit", "-qm", "x") }
  const r = await g.shell("s1", "python3 gen.py && git add -A && git commit -qm x", write)
  assert.equal(r.effect, "allow"); assert.match(r.text, /^out\n.*test\/late\.sh/s)
  await g.skill("s1", "test-design")
  assert.equal((await g.shell("s1", "python3 gen.py && git add -A && git commit -qm x", write)).text, "out")
})
test("a commit outside a repository does not break the gate", async () => {
  const g = await start(base)
  assert.equal((await g.shell("s1", "git commit -m x")).effect, "allow")
})
test("every listed skill is installed", async () => {
  const { existsSync } = await import("node:fs"); const { homedir } = await import("node:os")
  const dirs = [join(homedir(), ".config/opencode/skills"), join(homedir(), ".agents/skills")]
  assert.deepEqual(SKILLS.filter((s) => !dirs.some((d) => existsSync(join(d, s, "SKILL.md")))), [])
})

// Pure helpers of the hard reread gate.
test("isAgentsMdPath matches the project rules file only", () => {
  for (const p of ["AGENTS.md", "/repo/AGENTS.md", "docs/AGENTS.md", "sub/agents.md", "C:\\repo\\AGENTS.md"])
    assert.equal(isAgentsMdPath(p), true, p)
  for (const p of ["AGENTS.md.bak", "myAGENTS.md", "agents/README.md", "src/a.js"])
    assert.equal(isAgentsMdPath(p), false, p)
})
test("hardEnabled: option or env var, off by default", () => {
  assert.equal(hardEnabled({ hardReread: true }, {}), true)
  assert.equal(hardEnabled({}, { CONTEXT_GATE_HARD_REREAD: "1" }), true)
  assert.equal(hardEnabled({}, {}), false)
  assert.equal(hardEnabled(undefined, undefined), false)
})

// Compaction reminder (soft layer).
test("compaction reminds this project's sessions to re-read AGENTS.md", async () => {
  const g = await start(repo())
  await g.emit("session.compaction.ended", { sessionID: "s1" })
  assert.equal(g.synthetic.length, 1)
  assert.match(g.synthetic[0].text, /AGENTS\.md/)
  assert.equal(g.synthetic[0].delivery, "queue")
  assert.equal(g.synthetic[0].resume, true)
})
test("sessions of other projects are not reminded", async () => {
  const g = await start(repo(), { sessionDirectory: "/other/project" })
  await g.emit("session.compaction.ended", { sessionID: "s1" })
  assert.equal(g.synthetic.length, 0)
})

// Hard reread gate (opt-in layer).
const withAgentsMd = (dir) => { writeFileSync(join(dir, "AGENTS.md"), "rules\n"); return dir }

test("hard gate: after compaction, edits are denied until AGENTS.md is read again", async () => {
  const g = await start(withAgentsMd(repo()), { options: { hardReread: true } })
  await g.emit("session.compaction.ended", { sessionID: "s1" })
  const denied = await g.edit("s1", "src/a.js")
  assert.equal(denied.effect, "deny")
  assert.match(denied.message, /AGENTS\.md/)
  await g.read("s1", join(g.directory, "AGENTS.md"))
  assert.equal((await g.edit("s1", "src/a.js")).effect, "allow")
})
test("hard gate: a shell command that touched AGENTS.md also releases", async () => {
  const g = await start(withAgentsMd(repo()), { options: { hardReread: true } })
  await g.emit("session.compaction.ended", { sessionID: "s1" })
  await g.shell("s1", "cat AGENTS.md")
  assert.equal((await g.edit("s1", "src/a.js")).effect, "allow")
})
test("hard gate: reading another file does not release", async () => {
  const g = await start(withAgentsMd(repo()), { options: { hardReread: true } })
  await g.emit("session.compaction.ended", { sessionID: "s1" })
  await g.read("s1", join(g.directory, "src/a.js"))
  assert.equal((await g.edit("s1", "src/a.js")).effect, "deny")
})
test("hard gate off: compaction does not deny edits", async () => {
  const g = await start(withAgentsMd(repo()))
  await g.emit("session.compaction.ended", { sessionID: "s1" })
  assert.equal((await g.edit("s1", "src/a.js")).effect, "allow")
})
test("hard gate: without AGENTS.md nothing is denied", async () => {
  const g = await start(repo(), { options: { hardReread: true } })
  await g.emit("session.compaction.ended", { sessionID: "s1" })
  assert.equal((await g.edit("s1", "src/a.js")).effect, "allow")
})
test("hard gate: env var enables it too", async () => {
  process.env.CONTEXT_GATE_HARD_REREAD = "1"
  try {
    const g = await start(withAgentsMd(repo()))
    await g.emit("session.compaction.ended", { sessionID: "s1" })
    assert.equal((await g.edit("s1", "src/a.js")).effect, "deny")
  } finally { delete process.env.CONTEXT_GATE_HARD_REREAD }
})
test("hard gate: the skill gate still applies after the reread", async () => {
  const g = await start(withAgentsMd(repo()), { options: { hardReread: true } })
  await g.emit("session.compaction.ended", { sessionID: "s1" })
  await g.read("s1", join(g.directory, "AGENTS.md"))
  const denied = await g.edit("s1", "test/a.sh")
  assert.equal(denied.effect, "deny")
  assert.match(denied.message, /test-design/) // the skill gate, not the reread gate
})
