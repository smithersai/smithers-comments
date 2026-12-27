import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Fs from "node:fs/promises"
import * as Path from "node:path"
import { fileURLToPath } from "node:url"
import * as PublicApi from "../src/index.ts"
import { Cli, Sidecar } from "../src/index.ts"

const pkgRoot = fileURLToPath(new URL("..", import.meta.url))

const collectFiles = async (dir: string, exts: ReadonlyArray<string>): Promise<Array<string>> => {
  const out: Array<string> = []
  const entries = await Fs.readdir(dir, { withFileTypes: true })
  for (const entry of entries) {
    const full = Path.join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...(await collectFiles(full, exts)))
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      out.push(full)
    }
  }
  return out
}

describe("Docs parity and splash page", () => {
  it("checks relative links in the README, documentation, splash page and review hub", async () => {
    const mdFiles = [Path.join(pkgRoot, "README.md"), ...(await collectFiles(Path.join(pkgRoot, "docs"), [".md"]))]
    const broken: Array<string> = []

    const pages = ["docs/splash/index.html", "review/index.html"].map((file) => Path.join(pkgRoot, file))
    for (const file of [...mdFiles, ...pages]) {
      const content = await Fs.readFile(file, "utf8")
      const linkRe = file.endsWith(".html")
        ? /\b(?:href|src)=["']([^"'#?]+)[^"']*["']/gi
        : /\]\(([^)#\s]+)(?:#[^)\s]*)?\)/g
      for (const match of content.matchAll(linkRe)) {
        const href = match[1]!
        if (href.startsWith("http://") || href.startsWith("https://") || href.startsWith("mailto:")) continue
        const target = Path.resolve(Path.dirname(file), href)
        try {
          await Fs.access(target)
        } catch {
          broken.push(`${Path.relative(pkgRoot, file)} -> ${href}`)
        }
      }
    }

    expect(broken).toEqual([])
  })

  it("ensures docs/splash/index.html is self-contained with zero external network assets", async () => {
    const html = await Fs.readFile(Path.join(pkgRoot, "docs/splash/index.html"), "utf8")
    expect(html).toContain("<!doctype html>")
    expect(html).toContain("Smithers")
    expect(html).toContain("Comments")
    expect(html).toContain("Inline mode")
    expect(html).toContain("External mode")
    expect(html).not.toMatch(/<script[^>]+src=["']https?:/i)
    expect(html).not.toMatch(/<link[^>]+href=["']https?:/i)
  })

  it("names every review hub video after its card heading and scopes the comparison headers", async () => {
    const html = await Fs.readFile(Path.join(pkgRoot, "review/index.html"), "utf8")
    const videos = html.match(/<video\b[^>]*>/g) ?? []
    expect(videos.length).toBeGreaterThan(0)
    for (const video of videos) {
      const id = /aria-labelledby="([^"]+)"/.exec(video)?.[1]
      expect(id, video).toBeDefined()
      expect(html).toContain(`<h3 id="${id}">`)
    }
    expect(html.match(/<th(?![^>]*\bscope=)[\s>]/g)).toBeNull()
  })

  it.effect("documents every CLI subcommand shown in --help", () =>
    Effect.gen(function*() {
      let stdout = ""
      const code = yield* Cli.runCli(["--help"], {
        cwd: pkgRoot,
        stdout: (s) => {
          stdout += s
        },
        stderr: () => {}
      })
      expect(code).toBe(0)
      for (const cmd of ["init", "check", "lint", "fix", "extract", "render", "status"]) {
        expect(stdout).toContain(cmd)
      }
    }))

  it.effect("keeps the sidecar-format.md example parseable by Sidecar.parseSidecar", () =>
    Effect.gen(function*() {
      const doc = yield* Effect.promise(() =>
        Fs.readFile(Path.join(pkgRoot, "docs/concepts/sidecar-format.md"), "utf8")
      )
      const match = /```markdown\n([\s\S]*?)```/.exec(doc)
      expect(match?.[1]).toBeDefined()
      const parsed = yield* Sidecar.parseSidecar(match![1]!, "docs/concepts/sidecar-format.md")
      expect(parsed.source).toBe("src/auth/token.ts")
      expect(parsed.entries.map((e) => e.id)).toEqual([
        "token-module-overview",
        "verify-token-doc",
        "clock-skew-note"
      ])
    }))

  it("documents every exported namespace from src/index.ts in docs/reference/api.md", async () => {
    const apiDoc = await Fs.readFile(Path.join(pkgRoot, "docs/reference/api.md"), "utf8")
    const namespaces = Object.keys(PublicApi).filter((name) => name !== "targets")
    for (const ns of namespaces) {
      expect(apiDoc, `missing ## \`${ns}\` section in docs/reference/api.md`).toMatch(
        new RegExp(`^## \`${ns}\``, "m")
      )
    }
  })
})
