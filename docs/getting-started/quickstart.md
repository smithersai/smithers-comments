---
title: "Quickstart"
description: "Validate inline comments, move comments to .comments/, and generate commented virtual files."
---

# Quickstart

## Prerequisites

- Node.js 22.19 or later (Node 26 recommended).
- An existing repository directory.

## Run from a source checkout

The npm registry does not publish `smithers-comments` yet: the name returns 404, so `bunx smithers-comments` and `npx smithers-comments` fail. Until the first release, run the CLI from a source checkout. It needs Node.js 22.19 or later, pnpm, and bash or zsh:

```sh
git clone https://github.com/smithersai/smithers-comments.git "$HOME/smithers-comments"
(cd "$HOME/smithers-comments" && pnpm install --frozen-lockfile)
smithers-comments() { node "$HOME/smithers-comments/bin/smithers-comments.mjs" "$@"; }
smithers-comments --help
```

Every `smithers-comments` command below uses that shell function, run from the repository you want to check.

## Inline mode (zero config)

Run `check` inside any repository. Without a configuration file, Smithers Comments defaults to `inline` mode:

```sh
smithers-comments check
```

What `check` does:

1. Discovers source files matching the configured include globs (excluding `node_modules`, `.git`, `dist`, and `.comments`).
2. Lexes every comment without touching strings, regex literals, or compiler pragmas.
3. Runs deterministic structural checks (empty comments, broken `@ref` references, malformed JSDoc tags, policy rules).
4. Runs cached semantic validation via a Smithers flow. Each comment is keyed by `sha256(path, commentBody, anchoredCodeRegion, rubric)`. Unchanged comments are cache hits and make zero agent calls.

Example output:

```text
smithers-comments check (mode: inline)
  files: 12  comments: 34  diagnostics: 0
  cache: 34 hits, 0 misses (0 agent calls)
```

When a comment fails validation, `check` prints each diagnostic with its file, line, rule code, and message, and exits with code `1`:

```text
src/auth/token.ts:14  error  [stale-comment]  Comment claims tokens expire in 1 hour, but TOKEN_TTL_SECONDS is 900 (15 minutes).
smithers-comments check (mode: inline)
  files: 12  comments: 34  diagnostics: 1
  cache: 33 hits, 1 miss (1 agent call)
```

When scripting `smithers-comments check --json`, read the report from stdout and keep stderr separate. Cache warnings leave the report format and exit code unchanged. If a cache write fails, check the parent directory permissions. If the agent fails, the CLI exits with code `4`. An `ENOENT` startup diagnostic can mean the executable is missing. Verify its installation and the working directory before retrying. See [CLI diagnostics](../reference/cli.md).

To repair stale or invalid comments automatically through the Smithers fix workflow:

```sh
smithers-comments fix --dry-run
smithers-comments fix
```

## External mode

To move prose comments out of your source code and into `.comments/` (or any custom folder such as `.notes`):

```sh
smithers-comments init --mode external --dir .comments
smithers-comments extract
```

`extract` does three things atomically per file:

1. Parses every comment in your source files.
2. Keeps compiler, linter, shebang, and license pragmas inside the source file.
3. Strips prose comments from the source file and writes canonical sidecar files under `.comments/<relative-source-path>.md`, anchored by symbol name, line number, and a `code-hash` of the anchored code region.

Verify the repository in external mode:

```sh
smithers-comments check
```

In external mode, `check` verifies:

- No stray non-pragma comments were left in source files (when `strictExternal` is `true`, the default).
- Every sidecar file in `.comments/` parses cleanly and points to an existing source file.
- Every comment anchor resolves cleanly and its `code-hash` matches (or passes cached semantic validation).
- Virtual file projection succeeds with zero anchor conflicts.

## Generating commented virtual files

When you want to read, review, publish docs from, or pass commented source files to downstream tools without dirtying your working tree:

```sh
# Print one virtual commented file to stdout
smithers-comments render --file src/auth/token.ts

# Materialize the entire virtual commented tree into a directory
smithers-comments render --out .smithers/comments-view

# Or switch back to inline mode by writing comments back into source files
smithers-comments render --in-place
```

In a Smithers workspace, wire virtual files and incremental comment checks directly into `PACKAGE.ts`:

```ts
import { Smithers } from "@smthrs/targets"
import { targets } from "smithers-comments"

const comments = targets({
  mode: "external",
  commentsDir: ".comments",
  include: ["src/**/*.ts"]
})

export const Package = Smithers.Package({
  targets: {
    commentsLint: comments.lint,
    commentsVirtual: comments.virtualFiles,
    commentsMaterialize: comments.materialize
  }
})
```

## What Smithers Comments never touches

- `check` and `status` never modify source files or sidecar files.
- `render --file` and `render --out <dir>` never modify source files.
- `extract` never removes pragmas (shebangs, `SPDX-License-Identifier`, `@ts-expect-error`, `eslint-disable`, `go:generate`, `noqa`, and others listed in [Modes](../concepts/modes.md)).
- Cache files live under `.smithers/` (never beside your source files).

## Next steps

- Read [Inline and External Modes](../concepts/modes.md).
- Inspect the [External Sidecar Format](../concepts/sidecar-format.md).
- Wire up [Smithers Virtual Files](../concepts/virtual-files.md).

## Checking the documented behavior

The command tests run the shell function from this guide outside the checkout and check its help output.
The repository tests exercise malformed and orphaned sidecars and check that a failed source replacement restores
the original sidecar bytes. They also verify that a failed agent leaves source intact. The [cache tests](../../test/cli-cache-warnings.test.ts) parse stdout after a read or write failure.

After installing dependencies, run `pnpm exec vitest run test/documented-commands.test.ts test/cli-repository.test.ts test/cli-cache-warnings.test.ts` from the repository root.

See [documented-commands.test.ts](../../test/documented-commands.test.ts) and [cli-repository.test.ts](../../test/cli-repository.test.ts).
Update this page in the same change as a [linked test](../../.smithers/doc-tests.json).
