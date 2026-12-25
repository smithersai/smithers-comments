# Runtime safety audit

Each record covers a whole runtime file. Review its boundaries and evidence before replacing its SHA-256.
Use FV for modeled properties, FUZZ for generated cases, TEST for regressions and ARG for trust assumptions.
Run `python3 scripts/check-safety-audit.py` from the root.

The repository root and configured agent are trusted. Concurrent hostile renames between path checks and use
remain outside the model. Use isolated checkouts and a single cache writer. Proofs cover the stated properties
only. Hashes detect source drift without proving equivalence to TypeScript.

```text
[TEST] bin/smithers-comments.mjs 5d6a097c50e2957fbce2ceadafe04cc7f7ad9636b0766daec51a14cbb7652481 test/e2e.test.ts Selects local or packaged CLI and sanitizes fatal stderr.
[FUZZ] src/Agent.ts 22bc1a75d893edce74c0c8dd5fb3368566216492ae78b7e6c5ab004754d2fd45 test/fuzz.test.ts Treat configured shell commands as trusted. Parse replies as untrusted balanced JSON.
[TEST] src/Anchor.ts d1f4c1aa48094b16bbd7d25ffa6bf239f19077a6652dcb7da0aecdf12934a3c1 test/anchor.test.ts Local symbol maps must resolve duplicate patterns deterministically.
[TEST] src/Cache.ts 6bce531db42c3fce75df01474afeeddac333920846112dcfcde0c92776819126 test/workflow-cache.test.ts Validate persisted verdicts and use a null prototype before atomic replacement.
[TEST] src/Cli.ts 1781e53387e2d3e130fe8b093d26a7d5950e0b9dd66df7ec07184508cee5f601 test/security-and-cli.test.ts Keep user paths and command options separate from diagnostic output.
[TEST] src/Config.ts f6ade098d4d6e5842f32b9529cbe365c5b3fe2e9853e3aee1cf7beefb9086786 test/config.test.ts Reject invalid repository settings before enabling write modes.
[TEST] src/Extract.ts 226e2c1cc4578175e6fc308e46d05dc812cd6b47d4bdff77b6bd4cd0c2d8c72c test/e2e.test.ts Preserve pragmas when removing spans and exporting sidecars.
[TEST] src/Flows.ts 2070b1a1baec904d6118eae7efee3765cbeb04da2eb1ca2973b1e7915fa807c6 test/workflow-cache.test.ts Reuse verdicts only for matching inputs. Flush after validation.
[FUZZ] src/Lexer.ts f07ed13581855db1d45b2efb67e268089c0615adb082af92465f931d61b5535b test/fuzz.test.ts Bound cursor progress on malformed delimiters. NUL signals binary input.
[FUZZ] src/Sidecar.ts f5895c043bcea3e04dd68e494e72cc2191c6d3bc2a0bfc9707929b67a60111c8 test/fuzz.test.ts Parse untrusted sections without evaluating their contents.
[ARG] src/Targets.ts 286af1fb46101852f982fb523fa3733031a2f106ae905aed789959d1138b09f5 src/Flows.ts Target options are trusted build declarations delegating execution to flows.
[TEST] src/Validator.ts 93bf62b11ab37879e6f3fea1c177f9c8aee85f6164b7898f668074a849c6a5fb test/properties.test.ts Keep structural findings local to the matching comment and symbol.
[FV] src/VirtualFile.ts 02f641fb5544069534bc2e5c0604d8b15f0cfa9bde6d0ed527fb5b364eae6505 formal/Projection.lean Inclusive ranges count emitted lines. Materialization additionally relies on confined paths.
[ARG] src/index.ts 187b1494e609ea60e6aac449354a71e4b441c447baa4139682c536e7ed37c1f1 src/index.ts Static re-exports delegate runtime effects to the audited modules.
[TEST] src/internal/DocTags.ts e6dc108e3ddc705c3c87090946e154484805a756dfd1924e891539184b89c821 test/security-and-cli.test.ts Split path and symbol before repository probes.
[FV] src/internal/FsSafe.ts ee2c640e76624429aac40293327ea17f3dcae0d79971cdec61df2f9024aa70d0 formal/CommentsFormal.lean Lexical traversal exclusion precedes lstat checks and sibling temporary writes.
[TEST] src/internal/HashScan.ts e52ef5906dc8a8fef6cc24e124e3b51c4f8e5c851d227020c82e70274abe9e7d test/hash-dialects.test.ts Keep every ambiguous hash in the source because extraction deletes reported spans.
[TEST] src/internal/Repair.ts 0173d91ef600afc76fb99ea60b78cee1100d565ede3717748d5c6be7b9bf2d50 test/e2e.test.ts Apply edits against original offsets to avoid shifting later spans.
[TEST] src/internal/Repository.ts 6f81336802e0f45346fc9b600d81db4c48838f4a046b58cf93770c5a12cd0d23 test/security-and-cli.test.ts Reject symbolic links and parent paths before file access.
```
