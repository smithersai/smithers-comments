import { describe, expect, it } from "@effect/vitest"
import { spawnSync } from "node:child_process"
import * as Fs from "node:fs"
import * as Os from "node:os"
import * as Path from "node:path"
import { fileURLToPath } from "node:url"

// The npm registry has no `smithers-comments` package, so the documented way to
// run the CLI is from a source checkout. These tests run the shell function
// exactly as the documents print it, from a directory outside the checkout.

const pkgRoot = fileURLToPath(new URL("..", import.meta.url))
const documents = ["README.md", "docs/getting-started/quickstart.md"]
const warning = "the name returns 404"

describe("Documented commands run from a source checkout", () => {
  it.each(documents)("%s does not send readers to the unpublished registry package", (file) => {
    const lines = Fs.readFileSync(Path.join(pkgRoot, file), "utf8").split("\n")
    expect(lines.filter((line) => line.includes(warning)).length).toBe(1)
    const rest = lines.filter((line) => !line.includes(warning)).join("\n")
    expect(rest).not.toMatch(/\b(bunx|npx|pnpm dlx|yarn dlx)\s+(-y\s+)?smithers-comments\b/)
  })

  it("copies the same checkout command displayed on the landing page", () => {
    const page = Fs.readFileSync(Path.join(pkgRoot, "docs/splash/index.html"), "utf8")
    const command = /data-command="([^"]+)"/.exec(page)?.[1]
    expect(command).toBe("node ~/smithers-comments/bin/smithers-comments.mjs check")
    expect(page).toContain(`<code id="command">${command}</code>`)
  })

  it.each(documents)("%s defines a shell function that prints help from another directory", (file) => {
    const text = Fs.readFileSync(Path.join(pkgRoot, file), "utf8")
    const definition = /^smithers-comments\(\) \{ .* \}$/m.exec(text)?.[0]
    expect(definition, "shell function definition").toBeTruthy()
    expect(definition).toContain("\"$HOME/smithers-comments/bin/smithers-comments.mjs\"")
    const outside = Fs.mkdtempSync(Path.join(Os.tmpdir(), "smithers-comments-docs-"))
    try {
      const script = `${
        definition!.replaceAll("\"$HOME/smithers-comments/", "\"$SMITHERS_COMMENTS_CHECKOUT/")
      }\nsmithers-comments --help`
      const result = spawnSync("bash", ["-c", script], {
        cwd: outside,
        env: { ...process.env, SMITHERS_COMMENTS_CHECKOUT: pkgRoot },
        encoding: "utf8",
        timeout: 30_000
      })
      expect(result.status, result.stderr).toBe(0)
      expect(result.stdout).toContain("smithers-comments")
      expect(result.stdout).toContain("check")
      expect(Fs.readdirSync(outside)).toEqual([])
    } finally {
      Fs.rmSync(outside, { recursive: true, force: true })
    }
  })
})
