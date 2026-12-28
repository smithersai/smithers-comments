import * as Effect from "effect/Effect"
import { EventEmitter } from "node:events"
import { expect, it, vi } from "vitest"
import * as Agent from "../src/Agent.ts"

// File descriptor exhaustion is process-wide. Reproduce the Node event sequence without exhausting the test runner.
vi.mock("node:child_process", () => ({
  spawn() {
    const child = new EventEmitter()
    const error = Object.assign(new Error("spawn private-command EMFILE"), { code: "EMFILE" })
    process.nextTick(() => child.emit("error", error))
    return child
  }
}))

it("reports a spawn error even when the operating system could not create pipes", async () => {
  const validation = Effect.gen(function*() {
    const service = yield* Agent.AgentValidator
    return yield* Effect.flip(service.validate({
      path: "src/value.ts",
      language: "c-style",
      commentId: "value",
      commentStyle: "doc",
      commentBody: "Returns one.",
      anchoredCodeRegion: "function value() { return 1 }",
      rubric: "Compare return values",
      modelId: "default"
    }))
  })
  const layer = Agent.commandAgentLayer({ command: "private-command" })
  const failure = await Effect.runPromise(validation.pipe(Effect.provide(layer)))
  expect(failure.message).toBe("Agent command failed to start (EMFILE)")
})
