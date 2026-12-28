---
title: "TypeScript API Reference"
description: "Programmatic Effect, Smithers Flows, and Smithers Targets API exported by smithers-comments."
---

# TypeScript API Reference

`smithers-comments` exports clean, composable modules built on `effect` (`4.x`), `@smthrs/flows`, and `@smthrs/targets`.

```ts
import {
  Agent,
  Anchor,
  Cache,
  Cli,
  Config,
  Extract,
  Flows,
  Lexer,
  Sidecar,
  Targets,
  targets,
  Validator,
  VirtualFile
} from "smithers-comments"
```

## `Config`

- `Config.CommentsConfig` — Effect `Schema` for `.smithers/comments.json`.
- `Config.defaultConfig` — default configuration object.
- `Config.ConfigError` — `Schema.TaggedError("smithers-comments/ConfigError")`.
- `Config.parseConfig(raw: string): Effect.Effect<CommentsConfig, ConfigError>`
- `Config.loadConfig(cwd: string, configPath?: string): Effect.Effect<{ config: CommentsConfig; configPath: string; exists: boolean }, ConfigError>`
- `Config.validateCommentsDir(dir: string): Effect.Effect<string, ConfigError>`

## `Lexer`

- `Lexer.LanguageFamily` — `"c-style" | "hash" | "dash" | "markup"`
- `Lexer.CommentStyle` — `"line" | "block" | "doc"`
- `Lexer.LexedComment` — `{ id, style, raw, body, startOffset, endOffset, startLine, endLine, startColumn, endColumn, isInline, isPragma, anchorLine, indentation }`
- `Lexer.LexResult` — `{ language, comments, lineCount, eol, hasTrailingNewline }`
- `Lexer.detectLanguage(filePath: string): LanguageFamily | undefined`
- `Lexer.isPragmaComment(raw: string, body: string, startLine: number, extraPatterns?: ReadonlyArray<RegExp>): boolean`
- `Lexer.lexComments(source: string, filePath: string, options?: { preservePragmas?: boolean; extraPragmaPatterns?: ReadonlyArray<string> }): LexResult`
- `Lexer.stripProseComments(source: string, filePath: string, options?: { preservePragmas?: boolean; extraPragmaPatterns?: ReadonlyArray<string> }): { code: string; extracted: ReadonlyArray<LexedComment>; preservedPragmas: ReadonlyArray<LexedComment> }`

## `Anchor`

- `Anchor.AnchorSpec` — tagged union:
  - `{ readonly kind: "file" }`
  - `{ readonly kind: "symbol"; readonly symbol: string }`
  - `{ readonly kind: "line"; readonly line: number }`
  - `{ readonly kind: "pattern"; readonly pattern: string }`
- `Anchor.ResolvedAnchor` — `{ readonly line: number; readonly codeRegion: string; readonly codeHash: string }`
- `Anchor.AnchorError` — `Schema.TaggedError("smithers-comments/AnchorError")` with `reason: "dangling-anchor" | "ambiguous-anchor"`
- `Anchor.SourceIndex` — precomputed single-pass line and symbol index returned by `Anchor.indexSource(source, language)`.
- `Anchor.extractSymbols(source: string, language: Lexer.LanguageFamily): ReadonlyArray<{ name: string; line: number; params: ReadonlyArray<string>; callable: boolean; paramsComplete: boolean }>`
- `Anchor.computeCodeHash(codeRegion: string): string` — returns 8 lowercase hex characters.
- `Anchor.extractCodeRegion(source: string, line: number, placement: Sidecar.Placement): string`
- `Anchor.resolveAnchorSync(source: string, language: Lexer.LanguageFamily, anchor: AnchorSpec, placement: Sidecar.Placement, lineHint?: number)` — synchronous tagged result (`{ ok: true; value } | { ok: false; error }`).
- `Anchor.resolveAnchorIndexed(index: SourceIndex, anchor: AnchorSpec, placement: Sidecar.Placement, lineHint?: number)` — resolves an anchor against a precomputed `SourceIndex`.
- `Anchor.resolveAnchor(source: string, language: Lexer.LanguageFamily, anchor: AnchorSpec, placement: Sidecar.Placement, lineHint?: number): Effect.Effect<ResolvedAnchor, AnchorError>`
- `Anchor.inferAnchorIndexed(index: SourceIndex, comment: Lexer.LexedComment)` — infers an anchor against a precomputed `SourceIndex`.
- `Anchor.inferAnchor(source: string, language: Lexer.LanguageFamily, comment: Lexer.LexedComment): { anchor: AnchorSpec; line: number; placement: Sidecar.Placement; codeHash: string }`

## `Extract`

- `Extract.ExtractFileResult` — `{ sourcePath, sidecarPath, cleanCode, sidecar, commentsExtracted, pragmasPreserved }`
- `Extract.ExtractReport` — `{ commentsDir, dryRun, filesProcessed, commentsExtracted, pragmasPreserved, sidecarsWritten }`
- `Extract.extractFile(source: string, relPath: string, config: Config.CommentsConfig): ExtractFileResult` — strips non-pragma comments and builds an anchored `SidecarDocument`.
- `Extract.writeExtractedFile(cwd: string, result: ExtractFileResult, existingSidecar: Sidecar.SidecarDocument | undefined, dryRun: boolean): Effect.Effect<boolean, Flows.RepositoryError>` — merges entries and atomically writes the sidecar and stripped source with rollback on failure.

## `Sidecar`

- `Sidecar.Placement` — `"before" | "inline" | "after"`
- `Sidecar.SidecarEntry` — `{ id, anchor, line?, placement, style, codeHash?, body }`
- `Sidecar.SidecarDocument` — `{ source, version: 1, entries: ReadonlyArray<SidecarEntry> }`
- `Sidecar.SidecarParseError` — `Schema.TaggedError("smithers-comments/SidecarParseError")`
- `Sidecar.sidecarPathFor(commentsDir: string, sourceRelPath: string): string`
- `Sidecar.sourcePathFromSidecar(commentsDir: string, sidecarRelPath: string): string | undefined`
- `Sidecar.parseSidecar(content: string, filePath?: string): Effect.Effect<SidecarDocument, SidecarParseError>`
- `Sidecar.formatSidecar(doc: SidecarDocument): string`

## `VirtualFile`

- `VirtualFile.VirtualFile` — `{ path, content, digest, sourceDigest, commentsDigest, injectedCount, lineMap }`
- `VirtualFile.VirtualFileTree` — `{ files: ReadonlyMap<string, VirtualFile>; treeDigest: string }`
- `VirtualFile.VirtualFileProjectionError` — `Schema.TaggedError("smithers-comments/VirtualFileProjectionError")`
- `VirtualFile.renderCommentLines(filePath: string, language: Lexer.LanguageFamily, style: Lexer.CommentStyle, body: string, trailing?: boolean): Array<string>`
- `VirtualFile.projectFileSync(source: string, sidecar: Sidecar.SidecarDocument | undefined, filePath: string, options?: { onUnresolved?: "fail" | "skip" }): SyncProjection`
- `VirtualFile.projectFile(source: string, sidecar: Sidecar.SidecarDocument | undefined, filePath: string, options?: { onUnresolved?: "fail" | "skip" }): Effect.Effect<VirtualFile, VirtualFileProjectionError>`
- `VirtualFile.projectTree(sources: ReadonlyMap<string, string>, sidecars: ReadonlyMap<string, Sidecar.SidecarDocument>, options?: { onUnresolved?: "fail" | "skip" }): Effect.Effect<VirtualFileTree, VirtualFileProjectionError>`
- `VirtualFile.materializeTree(tree: VirtualFileTree, outDir: string, options?: { check?: boolean }): Effect.Effect<{ written: ReadonlyArray<string>; drifted: ReadonlyArray<string> }, VirtualFileProjectionError>`

## `Cache`

- `Cache.CacheKeyInput` — `{ path, language, mode, commentId, commentStyle, commentBody, anchoredCodeRegion, rubric, modelId }`
- `Cache.CacheVerdict` — `{ ok: boolean; diagnostics: ReadonlyArray<Validator.Diagnostic>; suggestedBody?: string; updatedAt: string }`
- `Cache.computeCacheKey(input: CacheKeyInput): string` — deterministic SHA-256 hex string.
- `Cache.CommentCacheStore` — Effect `Context.Service` with `get`, `set`, `size`, `flush`.
- `Cache.memoryCacheLayer(): Layer.Layer<CommentCacheStore>`
- `Cache.fileCacheLayer(cacheFilePath: string, warn?: (message: string) => Effect.Effect<void>): Layer.Layer<CommentCacheStore>` — sends recovery and I/O warnings to the supplied handler or the Effect warning logger.

## `Agent`

- `Agent.ValidationRequest` — `{ path, language, commentId, commentStyle, commentBody, anchoredCodeRegion, rubric, modelId }`
- `Agent.ValidationResponse` — `{ ok: boolean; diagnostics: ReadonlyArray<Validator.Diagnostic>; suggestedBody?: string }`
- `Agent.CommandAgentOptions` — `{ command, args?, cwd?, timeoutMs? }`
- `Agent.AgentError` — `Schema.TaggedError("smithers-comments/AgentError")`
- `Agent.AgentValidator` — Effect `Context.Service` with `validate(req)` and `fix(req, diagnostics)`.
- `Agent.validationPrompt(req: ValidationRequest): string` and `Agent.fixPrompt(req: ValidationRequest, diagnostics: ReadonlyArray<Validator.Diagnostic>): string`
- `Agent.parseAgentReply(req: ValidationRequest, reply: string): ValidationResponse | undefined`
- `Agent.heuristicLayer: Layer.Layer<AgentValidator>` — zero-network deterministic semantic validator.
- `Agent.noopLayer: Layer.Layer<AgentValidator>` — approves all structurally valid comments without semantic inspection.
- `Agent.commandAgentLayer(options: CommandAgentOptions): Layer.Layer<AgentValidator>` — live CLI-backed validator that writes prompts to stdin and parses JSON verdicts from stdout.

## `Validator`

- `Validator.Severity` — `"error" | "warning"`
- `Validator.Diagnostic` — `{ file, line, column, severity, code, commentId?, message }`
- `Validator.validateStructuralInline(...)` — pure Stage 1 inline checks.
- `Validator.validateStructuralExternal(...)` — pure Stage 1 external checks.

## `Flows`

Real `@smthrs/flows` (`Action.make`, `Flow.make`, `Interpreter.layer`) durable workflows:

- `Flows.LookupVerdictAction` / `Flows.StoreVerdictAction` — Smithers `Action`s reading and persisting verdicts in `CommentCacheStore`.
- `Flows.CheckCommentAction` — Smithers `Action` validating one comment via `AgentValidator`.
- `Flows.FixCommentAction` — Smithers `Action` fixing one comment via `AgentValidator`.
- `Flows.ProjectTreeAction` — Smithers `Action` projecting a `VirtualFileTree`.
- `Flows.CheckFileFlow` — Smithers `Flow` running cache lookup + `CheckCommentAction` on misses + cache persistence.
- `Flows.FixFileFlow` — Smithers `Flow` running `FixCommentAction` on failing comments.
- `Flows.RenderVirtualFlow` — Smithers `Flow` projecting a `VirtualFileTree`.
- `Flows.makeFlowLayer(...)` — registers all comment flows and action implementations into a Smithers `Interpreter.layer`.
- `Flows.discoverSources(cwd, config, explicitPaths?)` — discovers repository source files matching `include`/`exclude` globs.
- `Flows.runCheckRepository(options)` — runs the full check workflow across a repository, returning `CheckReport`. A rejected comment fails the run whether its verdict is new or cached. If the validator sent no error, the report adds a `stale-comment` error.
- `Flows.runFixRepository(options)` — runs the full fix workflow across a repository, returning `FixReport`.
- `Flows.runExtractRepository(options)` — extracts inline comments to external sidecars, returning `ExtractReport`.
- `Flows.runRenderRepository(options)` — projects (and optionally materializes) virtual files, returning `RenderReport`.
- `Flows.runStatusRepository(options)` — collects comment counts, sidecar counts, and cache statistics, returning `StatusReport`.

## `Targets` (and top-level `targets`)

- `targets(options: Targets.CommentTargetsOptions)` — returns `{ sources, sidecars, lint, virtualFiles, materialize }` built on `@smthrs/targets` (`Smithers.Filegroup`, `Smithers.Shell.Test`, `Smithers.Generate`, `Smithers.Materialize`).

## `Cli`

- `Cli.runCli(argv: ReadonlyArray<string>, options?: { cwd?: string; stdout?: (s: string) => void; stderr?: (s: string) => void }): Effect.Effect<number>` — returns the process exit code (`0 | 1 | 2 | 3 | 4`).
- `Cli.runCliMain(argv: ReadonlyArray<string>, cwd?: string): Promise<number>` — Promise entrypoint invoked by `bin/smithers-comments.mjs`.
