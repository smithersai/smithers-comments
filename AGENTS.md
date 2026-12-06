# AGENTS.md — `smithers-comments`

Guidance for contributors and autonomous coding agents working in `smithersai/smithers-comments`.

## Version Control

- Use **Jujutsu (`jj`)** exclusively — never invoke `git` directly.
- Base new work on `main@origin` in an isolated workspace; verify all gates pass before pushing to `main`.

## Architecture & Module Map

- `src/index.ts` — public API barrel (`Agent`, `Anchor`, `Cache`, `Cli`, `Config`, `Extract`, `Flows`, `Lexer`, `Sidecar`, `Targets`, `Validator`, `VirtualFile`, `targets`).
- `src/Lexer.ts` — multi-language comment lexer (`c-style`, `hash`, `dash`, `markup`) with pragma preservation.
- `src/Anchor.ts` — symbol & pattern anchoring for inline and sidecar comments.
- `src/Sidecar.ts` — `.comments/` external sidecar parser and canonical formatter.
- `src/Extract.ts` & `src/VirtualFile.ts` — inline extraction and deterministic virtual commented file projection.
- `src/Validator.ts` — Stage 1 structural checks (empty comments, empty TODOs, `@ref` symbol/path checks, JSDoc `@param` checks).
- `src/Agent.ts` — Stage 2 semantic validation backends (`heuristicLayer`, `noopLayer`, `commandAgentLayer`) and string-aware balanced JSON object extraction (`parseAgentReply`).
- `src/Cache.ts` — content-addressed SHA-256 verdict caching (`canonicalJson` + atomic persistence).
- `src/Flows.ts`, `src/Targets.ts`, `src/Cli.ts` — Smithers Action/Flow DAGs, target helpers, and CLI entrypoint (`bin/smithers-comments.mjs`).
- `src/internal/` — `DocTags.ts`, `FsSafe.ts` (repository-root confinement & symlink rejection), `Repair.ts`, `Repository.ts`.
- `formal/CommentsFormal.lean` — Lean 4 formal proofs for `@ref` path confinement and balanced JSON string-aware scanning termination & soundness (0 `sorry`, 0 custom axioms).
- `bench/run.ts` — reproducible microbenchmark harness (warmup + p50/p95/p99 + ops/sec + MB/s).
- `test/` — Vitest unit, property, docs-parity, security, E2E, benchmark, and `@smthrs/fuzz` suites.

## Engineering & Security Invariants

1. **Repository-root confinement** — all sidecar reads/writes and `@ref` file probes pass through `FsSafe.safeRelative` and `FsSafe.confinedPath` (rejecting `..`, POSIX `/...`, Windows drive letters `[A-Za-z]:`, NUL/CR/LF bytes, and symbolic links).
2. **Crash-free parsing & bounded scanning** — `Lexer`, `Sidecar.parseSidecar`, and `Agent.parseAgentReply` never throw on arbitrary/adversarial input and terminate linearly/polynomially.
3. **Docs parity** — `test/docs.test.ts` enforces zero broken relative links across `README.md` and `docs/**/*.md`, CLI help coverage, parseable sidecar examples, and complete `docs/reference/api.md` namespace coverage.
4. **Strict linting & formatting** — keep `vibelang` typechecks, `eslint` (JSDoc + invariants, `--max-warnings=0`), `dprint`, and circular-import checks 100% green.

## Verification Commands

```bash
pnpm check                 # Viblang typecheck (src, test, bench)
pnpm circular              # Verify zero circular imports
pnpm lint                  # Viblang + ESLint (max-warnings=0) + dprint check
pnpm test                  # Full Vitest suite (unit, property, fuzz, security, docs, E2E)
pnpm test:fuzz             # Feedback-guided @smthrs/fuzz suites (6,000+ adversarial cases)
pnpm bench                 # Reproducible hot-path benchmarks (p50/p95/p99/ops/sec)
pnpm bench -- --smoke      # Fast benchmark smoke mode for CI
pnpm benchmark             # Vitest end-to-end throughput & cache speedup benchmarks
pnpm formal                # Verify Lean 4 formal proofs (`cd formal && lake build`)
pnpm build                 # Build ESM + CJS dist artifacts
```

Run `pnpm format` (`dprint fmt`) before committing.
