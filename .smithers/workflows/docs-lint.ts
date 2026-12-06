import { Flow } from "@smthrs/flow"
import { Node } from "@smthrs/plan"
import { CiJob } from "@smthrs/sandbox"
import { Schema } from "effect"

const docsAndLint = CiJob.make("docs-and-lint", {
  steps: [
    { name: "install", run: "pnpm install --frozen-lockfile", timeoutSeconds: 300 },
    { name: "docs-parity", run: "pnpm exec vitest run test/docs.test.ts", timeoutSeconds: 180 },
    { name: "typecheck-vibelang", run: "pnpm run check", timeoutSeconds: 300 },
    { name: "lint-eslint-dprint", run: "pnpm run lint", timeoutSeconds: 300 },
    { name: "circular-check", run: "pnpm run circular" }
  ]
})

const testSuite = CiJob.make("test-suite", {
  needs: ["docs-and-lint"],
  steps: [
    { name: "install", run: "pnpm install --frozen-lockfile", timeoutSeconds: 300 },
    { name: "vitest", run: "pnpm run test", timeoutSeconds: 300 },
    { name: "build", run: "pnpm run build", timeoutSeconds: 300 }
  ]
})

export default Flow.make("docs-lint", {
  description: "Verify smithers-comments docs parity, vibelang typecheck, eslint, dprint formatting, circular imports, and full test suite.",
  capabilities: ["sandbox:job"],
  modelInvocable: true,
  payload: {
    run: Schema.String,
    repo: Schema.String,
    sha: Schema.String,
    ref: Schema.String,
    event: Schema.String
  },
  success: Schema.Struct({
    docsAndLint: CiJob.Result,
    testSuite: CiJob.Result
  }),
  body: (run) =>
    Node.all({
      docsAndLint: docsAndLint.call(run),
      testSuite: testSuite.call(run)
    })
})
