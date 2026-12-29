import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Fs from "node:fs/promises"
import * as Os from "node:os"
import * as Path from "node:path"
import { Cli, Config } from "../src/index.ts"
import { runRenderRepository } from "../src/internal/Repository.ts"

const withRepo = async (
  files: Readonly<Record<string, string | Uint8Array>>,
  run: (root: string) => Promise<void>
): Promise<void> => {
  const root = await Fs.mkdtemp(Path.join(Os.tmpdir(), "sc-selection-"))
  try {
    for (const [rel, content] of Object.entries(files)) {
      await Fs.mkdir(Path.dirname(Path.join(root, rel)), { recursive: true })
      await Fs.writeFile(Path.join(root, rel), content)
    }
    await run(root)
  } finally {
    await Fs.rm(root, { recursive: true, force: true })
  }
}

const cli = async (cwd: string, ...args: ReadonlyArray<string>) => {
  let stderr = ""
  const code = await Effect.runPromise(Cli.runCli(args, {
    cwd,
    stdout: () => {},
    stderr: (text) => {
      stderr += text
    }
  }))
  return { code, stderr }
}

const sidecar = (source: string, body: string): string =>
  `---\nsource: ${source}\nversion: 1\n---\n\n## @note\nanchor: line 1\nplacement: before\nstyle: line\n\n${body}\n`

describe("render --in-place scope", () => {
  it("keeps sidecars whose source is outside the configured include globs", () => {
    const libSidecar = sidecar("lib/a.ts", "Library note.")
    const files = {
      ".smithers/comments.json": JSON.stringify({ ...Config.defaultConfig, include: ["src/**"] }),
      "src/a.ts": "run()\n",
      "lib/a.ts": "run()\n",
      ".comments/src/a.ts.md": sidecar("src/a.ts", "Source note."),
      ".comments/lib/a.ts.md": libSidecar
    }
    return withRepo(files, async (root) => {
      const run = await cli(root, "render", "--in-place", "--remove-sidecars")
      expect(run.code, run.stderr).toBe(0)
      expect(await Fs.readFile(Path.join(root, "src/a.ts"), "utf8")).toContain("Source note.")
      await expect(Fs.access(Path.join(root, ".comments/src/a.ts.md"))).rejects.toThrow()
      expect(await Fs.readFile(Path.join(root, "lib/a.ts"), "utf8")).toBe("run()\n")
      expect(await Fs.readFile(Path.join(root, ".comments/lib/a.ts.md"), "utf8")).toBe(libSidecar)
    })
  })
})

describe("sources that are not valid UTF-8", () => {
  const latin1 = (text: string): Buffer => Buffer.from(text, "latin1")
  const literal = "const s = \"caf\xE9\"\n"

  it("preserves a literal replacement character and a sibling with a shared prefix", () => {
    const valid = "const label = \"\uFFFD\"\n"
    const sibling = sidecar("src-old/a.ts", "Unselected.")
    return withRepo({
      "src/a.ts": valid,
      ".comments/src/a.ts.md": sidecar("src/a.ts", "Selected."),
      "src-old/a.ts": latin1(literal),
      ".comments/src-old/a.ts.md": sibling
    }, async (root) => {
      const run = await cli(root, "render", "src", "--in-place", "--remove-sidecars")
      expect(run.code, run.stderr).toBe(0)
      const rendered = await Fs.readFile(Path.join(root, "src/a.ts"), "utf8")
      expect(rendered).toContain("Selected.")
      expect(rendered).toContain(valid)
      await expect(Fs.access(Path.join(root, ".comments/src/a.ts.md"))).rejects.toThrow()
      expect((await Fs.readFile(Path.join(root, "src-old/a.ts"))).equals(latin1(literal))).toBe(true)
      expect(await Fs.readFile(Path.join(root, ".comments/src-old/a.ts.md"), "utf8")).toBe(sibling)
    })
  })

  it("refuses an in-place render before changing any file", () => {
    const files = {
      "src/a.ts": "run()\n",
      "src/b.ts": latin1(literal),
      ".comments/src/a.ts.md": sidecar("src/a.ts", "First note."),
      ".comments/src/b.ts.md": sidecar("src/b.ts", "Second note.")
    }
    return withRepo(files, async (root) => {
      const run = await cli(root, "render", "--in-place", "--remove-sidecars")
      expect(run.code).toBe(3)
      expect(run.stderr).toContain("src/b.ts: the file is not valid UTF-8")
      for (const [rel, content] of Object.entries(files)) {
        expect((await Fs.readFile(Path.join(root, rel))).equals(Buffer.from(content)), rel).toBe(true)
      }
    })
  })

  it("refuses to extract before changing any file", () => {
    const files = {
      "src/a.ts": "// First note.\nrun()\n",
      "src/b.ts": latin1(`// Second note.\n${literal}`)
    }
    return withRepo(files, async (root) => {
      const run = await cli(root, "extract")
      expect(run.code).toBe(3)
      expect(run.stderr).toContain("src/b.ts: the file is not valid UTF-8")
      for (const [rel, content] of Object.entries(files)) {
        expect((await Fs.readFile(Path.join(root, rel))).equals(Buffer.from(content)), rel).toBe(true)
      }
      await expect(Fs.access(Path.join(root, ".comments/src/a.ts.md"))).rejects.toThrow()
    })
  })

  it("does not block extraction when the file needs no rewrite", () =>
    withRepo({ "src/a.ts": "// First note.\nrun()\n", "src/b.ts": latin1(literal) }, async (root) => {
      const run = await cli(root, "extract")
      expect(run.code, run.stderr).toBe(0)
      expect((await Fs.readFile(Path.join(root, "src/b.ts"))).equals(latin1(literal))).toBe(true)
    }))
})

describe("explicit path selection", () => {
  it("reports an orphaned sidecar inside the selected paths only", () =>
    withRepo({
      "src/a.ts": "run()\n",
      "lib/a.ts": "run()\n",
      ".comments/src/gone.ts.md": sidecar("src/gone.ts", "Orphaned note.")
    }, async (root) => {
      for (const paths of [[], ["."], ["src"]]) {
        const run = await cli(root, "extract", ...paths)
        expect(run.code, `extract ${paths.join(" ")}`).toBe(3)
        expect(run.stderr).toContain("orphan-sidecar")
      }
      const unrelated = await cli(root, "extract", "lib")
      expect(unrelated.code, unrelated.stderr).toBe(0)
    }))

  it("requires --file to name one source file", () =>
    withRepo({ "src/a.ts": "first()\n", "src/b.ts": "second()\n" }, async (root) => {
      const render = (file: string) =>
        Effect.runPromise(Effect.result(runRenderRepository({ cwd: root, config: Config.defaultConfig, file })))

      const directory = await render("src")
      expect(directory._tag).toBe("Failure")
      if (directory._tag === "Failure") {
        expect(directory.failure.message).toContain("Source file not found or unsupported: src")
      }

      for (const file of ["src/b.ts", "./src/b.ts"]) {
        const single = await render(file)
        expect(single._tag, file).toBe("Success")
        if (single._tag === "Success") {
          expect(single.success.singleFileContent).toContain("second()")
        }
      }
    }))
})
