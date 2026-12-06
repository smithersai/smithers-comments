# smithers-comments

[![CI](https://github.com/smithersai/smithers-comments/actions/workflows/ci.yml/badge.svg)](https://github.com/smithersai/smithers-comments/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

Agentic comment workflows powered by [Smithers](https://github.com/smithersai/smithers).

`smithers-comments` keeps codebase comments accurate and incremental across two modes:

1. **Inline mode** — comments live in your source files; Smithers continuously lints structure, verifies symbol references, and runs cached agent validation only on comments whose text or anchored code changed.
2. **External mode** — prose comments live outside source code in `.comments/` (or any configured folder); source files stay clean (preserving compiler/linter pragmas), and Smithers virtual files and workflows generate commented files on demand.

## Quickstart

```sh
# Check comments in inline mode (zero config)
bunx smithers-comments check

# Initialize external mode with a custom folder
bunx smithers-comments init --mode external --dir .comments

# Move inline comments into .comments/
bunx smithers-comments extract

# Project source + .comments/ into virtual commented files
bunx smithers-comments render --out .smithers/comments-view
```

## Verification, Formal Proofs, Fuzzing & Benchmarks

| Pillar               | Command                                      | What it verifies                                                                                                                                                                                                                                                            |
| -------------------- | -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Typecheck & lint     | `pnpm check && pnpm circular && pnpm lint`   | Viblang typechecks, acyclic module graph, ESLint invariants (`--max-warnings=0`), and `dprint` formatting                                                                                                                                                                   |
| Unit, property & E2E | `pnpm test`                                  | Lexer, anchor, sidecar, virtual-file, cache, docs-parity, security, property, fuzz, and CLI E2E suites                                                                                                                                                                      |
| Adversarial fuzzing  | `pnpm test:fuzz`                             | Feedback-guided `@smthrs/fuzz` suites covering lexer, sidecar parser, virtual projector, balanced JSON replies, `@ref` path confinement, and cache hashing (6,000+ cases)                                                                                                   |
| Formal verification  | `pnpm formal` (`cd formal && lake build`)    | Lean 4 proofs ([`formal/CommentsFormal.lean`](./formal/CommentsFormal.lean)) of `@ref` path confinement (rejecting `..`, POSIX/Windows OS-absolute escapes, and control bytes) and string-aware balanced JSON scanning termination & soundness (0 `sorry`, 0 custom axioms) |
| Benchmarks           | `pnpm bench` (`pnpm bench -- --smoke` in CI) | Reproducible warmup + p50/p95/p99 latency, ops/sec, and MB/s for comment extraction, `@ref` resolution, cache key hashing, balanced JSON scanning, and virtual projection ([`bench/run.ts`](./bench/run.ts)); plus `pnpm benchmark` for Vitest end-to-end cache speedup     |

## Documentation

- [Contributor & Agent Guide](./AGENTS.md)
- [1-Pager Splash Page](./docs/splash/index.html)
- [Documentation Home](./docs/README.md)
- [Quickstart](./docs/getting-started/quickstart.md)
- [Inline and External Modes](./docs/concepts/modes.md)
- [External Sidecar Format](./docs/concepts/sidecar-format.md)
- [Smithers Virtual Files](./docs/concepts/virtual-files.md)
- [Caching and Workflows](./docs/concepts/caching-and-workflows.md)
- [CLI Reference](./docs/reference/cli.md)
- [Configuration Reference](./docs/reference/config.md)
- [TypeScript API Reference](./docs/reference/api.md)

## License

MIT
