/**
 * Drives the real shipped CLI on a throwaway project with a local stub in place of the agent (no model, no network).
 * The stub logs each call, so the count is exactly how often a user would pay for a review.
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { runCliMain } from "../../src/Cli.ts"

const dir = mkdtempSync(join(tmpdir(), "comments-"))
mkdirSync(join(dir, "src"))
mkdirSync(join(dir, ".smithers"))
const log = join(dir, "calls.log")
writeFileSync(log, "")
writeFileSync(join(dir, "stub.mjs"), `import { appendFileSync, readFileSync } from "node:fs"
readFileSync(0); appendFileSync(${JSON.stringify(log)}, "x"); console.log('{"ok":true,"diagnostics":[]}')\n`)
writeFileSync(join(dir, ".smithers/comments.json"), JSON.stringify({ version: 1, mode: "inline", agent: "smithers" }))
process.env.SMITHERS_COMMENTS_AGENT_CMD = `"${process.execPath}" "${join(dir, "stub.mjs")}"`

const functions = Array.from({ length: 20 }, (_, i) => `/** Retries job ${i} and gives up after 5 attempts. */
export function job${i}(run: () => boolean): boolean {
  const started = Date.now()
  let attempts = 0
  let ok = false
  const label = "job${i}"
  while (!ok && attempts < 5) {
    attempts++
    ok = run()
  }
  return ok && started > 0 && label !== ""
}
`).join("\n")

const step = async (label: string, source: string) => {
  writeFileSync(join(dir, "src/jobs.ts"), source)
  const before = readFileSync(log).length
  const write = process.stdout.write
  process.stdout.write = () => true
  const exit = await runCliMain(["check", "--json"], dir).finally(() => { process.stdout.write = write })
  console.log(JSON.stringify({ step: label, comments: 20, agentCalls: readFileSync(log).length - before, exit }))
}

await step("first run", functions)
await step("nothing changed (control)", functions)
await step("one blank line added at top of file", "\n" + functions)
await step("back to original (control)", functions)
await step("job3 now gives up after 50 attempts, on line 6 of the function", functions.replace(/(job3"\n.*?attempts < )5/s, (_, head: string) => `${head}50`))
