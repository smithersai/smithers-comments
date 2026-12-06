import { Smithers } from "@smthrs/targets"

const sources = Smithers.Filegroup({
  srcs: [
    Smithers.glob("**/*", { exclude: ["**/node_modules/**", "**/.jj/**", "**/.git/**", "dist/**", "formal/.lake/**"] })
  ]
})

const script = (name: string) =>
  Smithers.Shell.Test({
    shell: `pnpm run ${name}`,
    data: [sources]
  })

export const Package = Smithers.Package({
  targets: {
    sources,
    check: script("check"),
    circular: script("circular"),
    lib: script("build"),
    fmt: Smithers.Shell.Test({ shell: "pnpm exec dprint check", data: [sources] }),
    lint: script("lint"),
    test: script("test"),
    bench: script("benchmark"),
    docs: Smithers.Shell.Test({ shell: "pnpm exec vitest run test/docs.test.ts", data: [sources] })
  }
})
