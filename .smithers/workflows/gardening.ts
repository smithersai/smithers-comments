import { Flow } from "@smthrs/flow"
import { Node } from "@smthrs/plan"
import { CiJob } from "@smthrs/sandbox"
import { Schema } from "effect"

const promptCheck = CiJob.make("gardening-prompt", {
  steps: [
    {
      name: "verify-prompt",
      run: "test -s .smithers/prompts/gardening.md && head -n 5 .smithers/prompts/gardening.md"
    }
  ]
})

const checkAndLint = CiJob.make("check-and-lint", {
  steps: [
    { name: "install", run: "pnpm install --frozen-lockfile", timeoutSeconds: 300 },
    { name: "typecheck", run: "pnpm run check", timeoutSeconds: 300 },
    { name: "circular", run: "pnpm run circular" },
    { name: "lint", run: "pnpm run lint", timeoutSeconds: 300 }
  ]
})

const testAndBuild = CiJob.make("test-and-build", {
  needs: ["check-and-lint"],
  steps: [
    { name: "install", run: "pnpm install --frozen-lockfile", timeoutSeconds: 300 },
    { name: "test", run: "pnpm run test", timeoutSeconds: 300 },
    { name: "build", run: "pnpm run build", timeoutSeconds: 300 },
    { name: "cli-help-smoke", run: "node bin/smithers-comments.mjs --help >/dev/null" }
  ]
})

export default Flow.make("gardening", {
  description: "Daily smithers-comments gardening: verify prompt, typecheck, circular check, eslint/dprint/vibelang lint, test suite, and build.",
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
    promptCheck: CiJob.Result,
    checkAndLint: CiJob.Result,
    testAndBuild: CiJob.Result
  }),
  body: (run) =>
    Node.all({
      promptCheck: promptCheck.call(run),
      checkAndLint: checkAndLint.call(run),
      testAndBuild: testAndBuild.call(run)
    })
})
