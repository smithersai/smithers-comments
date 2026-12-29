# Runtime safety audit

Each record covers a whole runtime file. Review its boundaries and evidence before replacing its SHA-256.
Use FV for modeled properties, FUZZ for generated cases, TEST for regressions and ARG for trust assumptions.
Run `python3 scripts/check-safety-audit.py` from the root.

The repository root and configured agent are trusted. Concurrent hostile renames between path checks and use
remain outside the model. Use isolated checkouts and a single cache writer. Proofs cover the stated properties
only. Hashes detect source drift without proving equivalence to TypeScript.

```text
[TEST] bin/smithers-comments.mjs 5d6a097c50e2957fbce2ceadafe04cc7f7ad9636b0766daec51a14cbb7652481 test/e2e.test.ts Selects local or packaged CLI and sanitizes fatal stderr.
[FUZZ] src/Agent.ts 29cc643e0efaaa0d8b8aabe7eb9775be436edd901e850a181a1325433b674a49 test/fuzz.test.ts Parse untrusted replies as balanced JSON. Discard child stderr and exclude command text and output from process failures (test/cli-repository.test.ts and test/flow-execution.test.ts).
[TEST] src/Anchor.ts 773815350adecd0712d19f95b528ada73f819765dd8969709737ebe658ce2843 test/anchor.test.ts Keep Python class names distinct from legacy sidecar keys, resolve duplicate patterns deterministically and cap nested signature scans at 8,192 characters.
[TEST] src/Cache.ts d01eb9967a4276a075aec1b71ee436d2f8c092885f93eebfac354e926be1faad test/workflow-cache.test.ts Validate persisted verdicts and use a null prototype before atomic replacement. Report only bounded error codes and aggregate rejected entries (test/cli-cache-warnings.test.ts).
[TEST] src/Cli.ts 20eba2bfa3f7d15c90f44d653551a3e062fb675d62b58aaff66186319dc76ed6 test/cli-repository.test.ts Render help returns before loading configuration or writing files. Conflicting destinations fail before rendering. Cache warnings use injected stderr and preserve JSON stdout (test/cli-cache-warnings.test.ts).
[TEST] src/Config.ts f6ade098d4d6e5842f32b9529cbe365c5b3fe2e9853e3aee1cf7beefb9086786 test/config.test.ts Reject invalid repository settings before enabling write modes.
[TEST] src/Extract.ts 7ded77899834f695d3d6801b84feb0de1dbdd72b00629609957efdaf62bda727 test/e2e.test.ts Preserve pragmas when removing spans and exporting sidecars.
[TEST] src/Flows.ts 372fec5e96c6c98901ae2f3be4d035d92d9bdacaea88fa00aa7563c012196dca test/workflow-cache.test.ts Reuse verdicts only for matching inputs. Report rejections identically on hits and misses. Flush after validation.
[FUZZ] src/Lexer.ts a21354f0e458d6981738183ca1d5b53f707d749c0530c7e7619f693b24608022 test/fuzz.test.ts Bound cursor progress on malformed delimiters. NUL signals binary input.
[FUZZ] src/Sidecar.ts 2b913b4728932b00c7f6dda6ec491d47a7e12e981e3d47b24d57942249f15b58 test/fuzz.test.ts Parse untrusted sections without evaluating their contents.
[ARG] src/Targets.ts 286af1fb46101852f982fb523fa3733031a2f106ae905aed789959d1138b09f5 src/Flows.ts Target options are trusted build declarations delegating execution to flows.
[TEST] src/Validator.ts 3b08738fa5eef45f943bc877cded090826f56016374d238b43a08015899c5712 test/properties.test.ts Keep structural findings local to the matching comment and symbol.
[FV] src/VirtualFile.ts d485f728c5ba64d63cf4fc4bbd14a20d6cd6d7c89a790d2fdb1d4b0ccda9b36e formal/Projection.lean Inclusive ranges count emitted lines. Materialization additionally relies on confined paths.
[ARG] src/index.ts 187b1494e609ea60e6aac449354a71e4b441c447baa4139682c536e7ed37c1f1 src/index.ts Static re-exports delegate runtime effects to the audited modules.
[TEST] src/internal/CommentOrder.ts 5c7bcbf7c3824ef2a1b66e14d177ac0969eb26e56684cba27be71deebfab8ca8 test/comment-order.test.ts Pure total order over untrusted ids. Compares digit runs as text without number parsing.
[TEST] src/internal/DocTags.ts 73a0243c1a8dd086bff0cb081ada117297e82eb4d5518cdebb83ac5a6a5293e9 test/doc-tags.test.ts Rename only the parsed root. Split path and symbol before repository probes. Ignore references in matching backtick runs.
[FV] src/internal/FsSafe.ts ee2c640e76624429aac40293327ea17f3dcae0d79971cdec61df2f9024aa70d0 formal/CommentsFormal.lean Lexical traversal exclusion precedes lstat checks and sibling temporary writes.
[TEST] src/internal/HashScan.ts 442b588d0dc967837720191c7c6489eceacd71ba234852a0c0832f1ec3c96ff7 test/hash-dialects.test.ts Keep every ambiguous hash in the source because extraction deletes reported spans.
[TEST] src/internal/JsRegex.ts bb1bdc77dcfad08572d3c8c119161b6cf866c51f73e883872ea01e78ff878867 test/e2e.test.ts Skip literal delimiters without consuming the next parameter or scanning past a newline.
[TEST] src/internal/Repair.ts 6e09ecf60b21d78c5334d060148f4779910d674a2fb7d26c2129bfcf3deebeca test/e2e.test.ts Apply edits against original offsets to avoid shifting later spans.
[TEST] src/internal/Repository.ts 2a5fc5395c46989a83865c4a4eb0663926bd1ae829ad79cd76c423626e2fc1dd test/security-and-cli.test.ts Reject symbolic links and parent paths. Check UTF-8 before rewriting and remove only rendered sidecars (test/repository-selection.test.ts).
```
