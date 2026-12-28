# smithers-comments

<pre align="center">
███████╗███╗   ███╗██╗████████╗██╗  ██╗███████╗██████╗ ███████╗
██╔════╝████╗ ████║██║╚══██╔══╝██║  ██║██╔════╝██╔══██╗██╔════╝
███████╗██╔████╔██║██║   ██║   ███████║█████╗  ██████╔╝███████╗
╚════██║██║╚██╔╝██║██║   ██║   ██╔══██║██╔══╝  ██╔══██╗╚════██║
███████║██║ ╚═╝ ██║██║   ██║   ██║  ██║███████╗██║  ██║███████║
╚══════╝╚═╝     ╚═╝╚═╝   ╚═╝   ╚═╝  ╚═╝╚══════╝╚═╝  ╚═╝╚══════╝
</pre>

<p align="center"><strong>Keep comments in sync with the code they describe.</strong></p>

<p align="center">
  <a href="#quickstart">Quickstart</a> ·
  <a href="docs/concepts/modes.md">Comment modes</a> ·
  <a href="docs/reference/cli.md">CLI reference</a> ·
  <a href="#documentation">Documentation</a>
</p>

[![CI](https://github.com/smithersai/smithers-comments/actions/workflows/ci.yml/badge.svg)](https://github.com/smithersai/smithers-comments/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

## Overview

[Smithers](https://github.com/smithersai/smithers) checks comments as code changes. Choose where to keep the prose.

1. **Inline mode** — comments live in your source files; Smithers continuously lints structure, verifies symbol references, and runs cached agent validation only on comments whose text or anchored code changed.
2. **External mode** — prose comments live outside source code in `.comments/` (or any configured folder); source files stay clean (preserving compiler/linter pragmas), and Smithers virtual files and workflows generate commented files on demand.

## Quickstart

The npm registry does not publish `smithers-comments` yet: the name returns 404, so `bunx smithers-comments` and `npx smithers-comments` fail. Until the first release, run the CLI from a source checkout. It needs Node.js 22.19 or later, pnpm, and bash or zsh:

```sh
git clone https://github.com/smithersai/smithers-comments.git "$HOME/smithers-comments"
(cd "$HOME/smithers-comments" && pnpm install --frozen-lockfile)
smithers-comments() { node "$HOME/smithers-comments/bin/smithers-comments.mjs" "$@"; }
smithers-comments --help
```

Every `smithers-comments` command below uses that shell function, run from the repository you want to check.

```sh
# Check comments in inline mode (zero config)
smithers-comments check

# Initialize external mode with a custom folder
smithers-comments init --mode external --dir .comments

# Move inline comments into .comments/
smithers-comments extract

# Project source + .comments/ into virtual commented files
smithers-comments render --out .smithers/comments-view
```

For automation, use `smithers-comments check --json` and capture stdout separately. Recoverable cache problems produce warnings on stderr. If the configured agent cannot run, check the [CLI reference](docs/reference/cli.md) for exit code 4 and the startup or process diagnostic.

## Verification, Formal Proofs, Fuzzing & Benchmarks

| Pillar               | Command                                         | Cloudflare verification                                          |
| -------------------- | ----------------------------------------------- | ---------------------------------------------------------------- |
| Typecheck & lint     | `pnpm check && pnpm circular && pnpm lint`      | Types, imports, ESLint and formatting                            |
| Unit, property & E2E | `pnpm test`                                     | Includes CLI, cache persistence and docs parity                  |
| Adversarial fuzzing  | `pnpm test:fuzz`                                | Feedback-guided parser, path, projection and cache tests         |
| Formal verification  | `pnpm formal`                                   | 43 Lean theorems covering paths, JSON scanning and virtual spans |
| Differential checks  | `node verify/differential.mjs` after Lean build | 12,000 Lean path comparisons and 12,000 lexer cases              |
| SMT                  | `python3 verify/smt/run_smt_suite.py --check`   | 4 Z3 models with 4 source pins and satisfiable premises          |
| Safety audit         | `python3 scripts/check-safety-audit.py`         | 18 runtime files reviewed in [SAFETY.md](./SAFETY.md)            |
| Benchmarks           | `pnpm bench` and `pnpm benchmark`               | p50/p95/p99, IQR, throughput and cold/warm cache parity          |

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

## Checking the documented behavior

The command tests run the shell function from this guide outside the checkout and check its help output.
The repository tests exercise malformed and orphaned sidecars and check that a failed source replacement restores
the original sidecar bytes. They also verify that a failed agent leaves source intact. The [cache tests](test/cli-cache-warnings.test.ts) parse stdout after a read or write failure.

After installing dependencies, run `pnpm exec vitest run test/documented-commands.test.ts test/cli-repository.test.ts test/cli-cache-warnings.test.ts` from the repository root.

See [documented-commands.test.ts](test/documented-commands.test.ts) and [cli-repository.test.ts](test/cli-repository.test.ts).
Update this page in the same change as a [linked test](.smithers/doc-tests.json).
