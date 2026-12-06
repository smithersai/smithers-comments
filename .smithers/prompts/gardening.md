# Daily Gardening Prompt - `smithersai/smithers-comments`

Run a thorough, maintainer-grade daily gardening pass on `smithersai/smithers-comments`. Act as an owner of the repository: verify every claim against live code and tests, land small high-signal improvements cleanly on `main` via isolated `jj` clones/workspaces (never invoke `git` directly), and clearly flag blockers that need human judgment.

## 1. Dead Code, Stray Artifacts & Loose Ends
- Audit `src/`, `bin/`, `scripts/`, and `test/` for unused helpers, dead branches, stale build artifacts, and circular dependencies (`pnpm circular`).
- Verify `.smithers/comments-cache.json` handling stays resilient against malformed/corrupted cache entries and non-portable `@ref` paths (symlink escapes and OS-absolute paths).
- Ensure `.github/workflows/release.yml` retains PR-only concurrency cancellation without ever cancelling `main` pushes or releases.

## 2. Unblocked Open Issues & Pull Requests
- Triage open PRs and issues; close superseded or resolved items with exact landing commit SHAs.
- Track upstream `@smthrs/{engine,flow,flows,plan,targets,fuzz}` and `effect` / `vibelang` version drift and verify compatibility when upgrading.

## 3. Strict Docs, API & CLI Parity
- Run `pnpm exec vitest run test/docs.test.ts` to verify live `Sidecar.parseSidecar` parsing of examples in `docs/concepts/sidecar-format.md` and namespace parity between `src/index.ts` and `docs/reference/api.md`.
- Keep `README.md`, `docs/concepts/*.md`, `docs/reference/api.md`, and `docs/reference/cli.md` (including `SMITHERS_COMMENTS_AGENT_CMD` and `--flag=value` syntax) strictly aligned with source code.
- Ensure `dprint check` passes (using `<!-- dprint-ignore -->` where parseable sidecar examples require exact line structure).

## 4. Tests, Property Verification & Packaging
- Run `pnpm check`, `pnpm circular`, `pnpm lint` (`vibelang`, `eslint --max-warnings=0`, `dprint check`), `pnpm test`, and `pnpm build`.
- Verify packed ESM, CJS, and CLI (`bin/smithers-comments.mjs`) entrypoints work cleanly.
- Expand property tests in `test/properties.test.ts` and security/CLI tests in `test/security-and-cli.test.ts` for any bug fixed.

## 5. Graduated Deterministic Smithers Cloud Crons
The following recurring checks have already graduated into deterministic Smithers Cloud workflows in `.smithers/workflows/` (registered in `.smithers/factory.json`):
- **`gardening`** (`20 8 * * *` America/Los_Angeles + manual): Daily gardening verification (prompt check, `pnpm check`, `pnpm circular`, `pnpm lint`, `pnpm test`, `pnpm build`).
- **`docs-lint`** (`10 5 * * *` America/Los_Angeles + manual): Runs docs parity (`vitest run test/docs.test.ts`), `vibelang` typecheck, `eslint --max-warnings=0`, `dprint check`, circular dependency check, and full Vitest suite.

## 6. Report & Flag Blockers
End every gardening run with:
1. Exact pushed commit SHAs and verification summary.
2. PRs/issues triaged or closed with evidence.
3. Major issues or dependency blockers clearly flagged for Will.
