import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import { Config, Extract, Sidecar, VirtualFile } from "../src/index.ts"
import { compareIds } from "../src/internal/CommentOrder.ts"
import { compare } from "../src/internal/FsSafe.ts"

const words = (alphabet: string): Array<string> => {
  const chars = ["", ...alphabet]
  return [...new Set(chars.flatMap((a) => chars.flatMap((b) => chars.map((c) => a + b + c))))]
}

describe("comment order", () => {
  it.effect("restores line-comment blocks of any length in source order", () =>
    Effect.gen(function*() {
      const cases = [
        { path: "src/a.ts", prefix: "//", code: "export const retry = 1\n" },
        { path: "src/a.py", prefix: "#", code: "def retry():\n    return 1\n" }
      ]
      for (const { code, path, prefix } of cases) {
        for (const count of [2, 9, 10, 12, 101]) {
          const block = Array.from({ length: count }, (_, i) => `${prefix} Step ${i + 1} of the policy.\n`)
          const source = block.join("") + code
          const { cleanCode, sidecar } = Extract.extractFile(source, path, Config.defaultConfig)
          const parsed = yield* Sidecar.parseSidecar(Sidecar.formatSidecar(sidecar!), path)
          for (const entries of [parsed.entries, [...parsed.entries].reverse()]) {
            const file = yield* VirtualFile.projectFile(cleanCode, { ...parsed, entries }, path)
            expect(file.content).toBe(source)
          }
        }
      }
    }))

  it("sorts sidecar entries by line, then placement, then numbered id", () => {
    const entry = (id: string, line: number, placement: Sidecar.Placement): Sidecar.SidecarEntry => ({
      id,
      anchor: { kind: "line", line },
      placement,
      style: "line",
      body: id
    })
    const sorted = [
      entry("n-12", 1, "before"),
      entry("n-2", 1, "inline"),
      entry("n-10", 1, "inline"),
      entry("n-1", 1, "after"),
      entry("n", 2, "before")
    ]
    expect(Sidecar.sortEntries([...sorted].reverse(), (e) => e.line ?? (e.id === "n" ? 2 : 1))).toEqual(sorted)
  })

  it("compares digit runs exactly and keeps code-unit order elsewhere", () => {
    expect(compareIds("c-9999", "c-10000")).toBeLessThan(0)
    expect(compareIds("c-0002", "c-10")).toBeLessThan(0)
    expect(compareIds("n-9007199254740992-b", "n-9007199254740993-a")).toBeLessThan(0)
    const plain = [...words("-.A_a"), "c-0001", "c-0002", "c-0010", "c-0100"]
    const changed = plain.flatMap((a) => plain.filter((b) => Math.sign(compareIds(a, b)) !== compare(a, b)))
    expect(changed).toEqual([])
  })

  it("is a total order that separates every pair of distinct ids", () => {
    const sorted = words("019-a").sort(compareIds)
    const wrong = sorted.flatMap((a, i) => sorted.filter((b, j) => Math.sign(compareIds(a, b)) !== Math.sign(i - j)))
    expect(wrong).toEqual([])
  })
})
