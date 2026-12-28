// Decision logic of the ISTQB gate. No OpenCode API here, so it can be tested
// with `node --test`.
import { execFileSync } from "node:child_process"
import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { basename, resolve } from "node:path"

// Loading any of these counts. Which ones fit the case is decided by the rule
// in AGENTS.md and by the review, not by this gate.
export const SKILLS = [
  "test-design", "test-analysis", "boundary-value-analysis", "decision-table-testing",
  "state-transition-testing", "combinatorial-testing", "white-box-testing", "model-based-testing",
  "test-driven-development", "bdd-scenarios", "acceptance-testing", "regression-testing",
  "flaky-test-analysis", "test-automation-architecture", "security-test-design", "performance-testing",
  "ml-data-testing", "ml-model-testing", "ai-system-testing", "mobile-app-testing",
  "financial-systems-testing", "game-testing", "gambling-system-testing", "automotive-software-testing",
]

export function isTestFile(path) {
  const p = String(path).replaceAll("\\", "/")
  if (/(^|\/)(node_modules|\.git|dist|build|obj|bin|vendor)\//.test(p)) return false
  const name = basename(p)
  if (/\.(md|txt|rst)$/i.test(name)) return false
  return (
    /(^|\/)(tests?|__tests__|e2e)\/./i.test(p) ||
    /[._-](test|spec)s?\.[a-z0-9]+$/i.test(name) ||
    /^test[_-].+\.[a-z0-9]+$/i.test(name) ||
    /[a-z0-9]Tests?\.(cs|java|kt|swift|php|scala)$/.test(name) ||
    name === "conftest.py"
  )
}

const GIT = String.raw`(?:^|[\s;&|(])(?:[^\s;&|()]*\/)?git((?:\s+(?:-[Cc]\s+(?:"[^"]*"|'[^']*'|\S+)|--?[\w-]+(?:=\S+)?))*)\s+`
const calls = (command, sub) => [...command.matchAll(new RegExp(`${GIT}${sub}(?![\\w-])([^;&|\\n]*)`, "g"))]

export const isCommit = (command) => calls(command, "commit").length > 0

const unquote = (s) => s.replace(/^(["'])(.*)\1$/s, "$2")

function expand(value, command) {
  let v = unquote(value)
  for (let i = 0; i < 3; i++) {
    v = v.replace(/\$\{?(\w+)\}?/g, (all, name) => {
      const m = command.match(new RegExp(`(?:^|[\\s;&(])${name}=("[^"]*"|'[^']*'|[^\\s;&|)]+)`))
      return m ? unquote(m[1]) : name === "HOME" ? homedir() : all
    })
  }
  return v.replace(/^~(?=\/|$)/, homedir())
}

// Every directory the command may commit in: its start directory, each `cd`
// target, and each `git -C` target.
export function commitDirs(command, cwd) {
  const dirs = [cwd]
  let at = cwd
  for (const m of command.matchAll(/(?:^|[\s;&|(])cd\s+(?:--\s+)?("[^"]*"|'[^']*'|[^\s;&|)]+)/g)) {
    at = resolve(at, expand(m[1], command))
    dirs.push(at)
  }
  for (const m of calls(command, "commit")) {
    for (const c of m[1].matchAll(/-C\s+("[^"]*"|'[^']*'|\S+)/g)) {
      for (const d of [...dirs]) dirs.push(resolve(d, expand(c[1], command)))
    }
  }
  return [...new Set(dirs)].filter(existsSync)
}

const git = (dir, ...args) =>
  execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"], maxBuffer: 1 << 26 })
const lines = (out) => out.split("\0").filter(Boolean)

function roots(command, cwd) {
  const found = new Set()
  for (const d of commitDirs(command, cwd)) {
    try { found.add(git(d, "rev-parse", "--show-toplevel").trim()) } catch {}
  }
  return [...found]
}

// Test files the commit in `command` is about to contain.
export function testFilesToCommit(command, cwd) {
  const adds = calls(command, "add").map((m) => m[2])
  const commits = calls(command, "commit").map((m) => m[2])
  const all =
    adds.some((a) => /(^|\s)(-A|--all|-u|--update|\.|:\/|\*)(?=\s|$)/.test(a)) ||
    commits.some((a) => /(^|\s)(--all|-(?!-)[b-ln-z]*a[a-z]*)(?=\s|$)/.test(a.replace(/"[^"]*"|'[^']*'/g, "")))
  const words = [...adds, ...commits].join(" ").split(/\s+/).map(unquote)
    .map((w) => w.replace(/^\.\//, "").replace(/\/$/, "")).filter((w) => w && !w.startsWith("-"))
  const named = (f) => words.some((w) => `/${f}`.endsWith(`/${w}`) || `/${f}`.includes(`/${w}/`))
  const files = new Set(words.filter((w) => /[/.]/.test(w) && isTestFile(w)))
  for (const root of roots(command, cwd)) {
    for (const f of lines(git(root, "diff", "--cached", "--name-only", "-z"))) if (isTestFile(f)) files.add(f)
    const changed = [
      ...lines(git(root, "diff", "--name-only", "-z")),
      ...lines(git(root, "ls-files", "--others", "--exclude-standard", "-z", "--full-name")),
    ]
    for (const f of changed) if (isTestFile(f) && (all || named(f))) files.add(f)
  }
  return [...files]
}

// Test files in commits made since `since` (seconds). Catches a command that
// writes a test and commits it in one go.
export function testFilesCommitted(command, cwd, since) {
  const files = new Set()
  for (const root of roots(command, cwd)) {
    const [time, ...names] = lines(git(root, "log", "-1", "--format=%ct%x00", "--name-only", "-z")).map((s) => s.trim())
    if (Number(time) >= since) for (const f of names) if (isTestFile(f)) files.add(f)
  }
  return [...files]
}

const list = (files) => files.slice(0, 5).join(", ") + (files.length > 5 ? `, and ${files.length - 5} more` : "")
const HOW =
  "Load `test-design` with the skill tool, plus the skill for each technique that fits " +
  "(for example decision-table-testing, state-transition-testing, boundary-value-analysis; flaky-test-analysis for unstable tests). " +
  "Derive or check the test cases with it, then record the skills, techniques, coverage, and known gaps in the plan or merge request."

export const denyMessage = (files) =>
  `ISTQB gate: no testing skill is loaded in this session, but this changes tests (${list(files)}). ${HOW} Then retry. Do not work around this gate.`
export const lateMessage = (files) =>
  `ISTQB gate: this command committed tests (${list(files)}) although no testing skill is loaded in this session. ${HOW} Correct the tests before you push or report the work as done.`

// The project rules file the hard reread gate watches for.
export const isAgentsMdPath = (path) => /(^|\/)AGENTS\.md$/i.test(String(path).replaceAll("\\", "/"))

// Hard reread mode is opt-in: plugin option `hardReread`, or the environment
// variable CONTEXT_GATE_HARD_REREAD (useful for folder-installed plugins).
export const hardEnabled = (options, env) =>
  options?.hardReread === true || /^(1|true|yes)$/i.test(env?.CONTEXT_GATE_HARD_REREAD ?? "")
