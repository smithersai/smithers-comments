# PORT-4043: which comments did this change make wrong?

**Decision: STAY** on the current lexer and regex stack. Do not switch to the claim graph in `engine.ts`.
Improving the existing key captures almost all of the benefit. Nothing here is wired into the shipped CLI.

## The problem

A developer who changes code wants to know which comments they just made wrong, without paying to re-review the rest.
Running the shipped CLI with a local stub agent on 20 comments (`shipped-cli.ts`) shows two failures:

| Edit                                     | Agent calls | Wanted |
| ---------------------------------------- | ----------- | ------ |
| None (control)                           | 0           | 0      |
| One blank line at the top of the file    | 20          | 0      |
| Retry limit 5 to 50, line 6 of function | 0          | 1      |

Inline comment IDs are `c_<line>_<column>` and are part of the cache key, so moving a comment re-reviews it. The key
covers only five non-empty lines of code, so later changes go unseen.

## What was compared

- **Today:** the shipped modules, executed. The replay calls them per file and skips the Flow and cache-file overhead.
- **Improved:** the shipped lexer, hashing the whole declaration without whitespace, comments or position.
- **Claim engine:** a cross-file graph over the TypeScript parser. It reports a claim only if the code supported it
  before the change and no longer does, for example "30 seconds" when another file's constant moves from 30000 to 90000.

## Real history

Each commit is replayed as if its author had forgotten the comments. "Found" counts comments the author did reword in
that commit. Authors also reword for other reasons and forget real updates, so these are proxies, not true accuracy.
Rules were tuned on hono only. got and TanStack Query were held out: 754 commits with code changes, 154 reworded comments.

| Held-out result         | Comments flagged | Found | Share of flags the author reworded |
| ----------------------- | ---------------- | ----- | ---------------------------------- |
| Today, offline checks   | 5                | 3     | 60%                                |
| Today, five-line region | 544              | 46    | 8%                                 |
| Today, agent called     | 9,075            | 78    | 0.9%                               |
| Improved                | 685              | 55    | 8%                                 |
| Claim engine, broken    | 11               | 5     | 45%                                |
| Claim engine, own code  | 607              | 54    | 9%                                 |
| Claim engine, any tier  | 13,472           | 83    | 0.6%                               |

- Improved makes 92% fewer agent calls than today but finds 23 fewer comments. Many of today's extra finds come from
  re-reviewing whatever moved.
- "Broken" reached 17 of 22 on hono and only 5 of 11 on held-out code. It found no cross-file case in real history; that
  ability is shown only by tests and the demo.
- Following dependencies is too noisy to show by default, so the demo prints only a count.
- After the held-out run, a test exposed a missed deleted-export case. Fixing it changed one count: "any tier" on got
  went from 4,197 to 4,199.

## Controlled edits

All three repositories, real documented functions:

| Edit                                 | Cases | Today, agent called | Improved | Claim engine |
| ------------------------------------ | ----- | ------------------- | -------- | ------------ |
| Logic changed in the first 5 lines   | 104   | 104                 | 104      | 104          |
| Logic changed below line 8           | 146   | 0                   | 146      | 146          |
| Blank line at top (should be 0)      | 465   | 465                 | 0        | 0            |
| Re-indented and spaced (should be 0) | 412   | 318                 | 0        | 4            |
| Note added inside (should be 0)      | 465   | 353                 | 0        | 2            |
| Local variable renamed (should be 0) | 66    | 33                  | 66       | 1            |

Speed does not favour the claim engine. On 308 files its first build takes 378 ms against 130 ms for today's per-comment
steps. Re-indexing one edited file then takes under 1 ms.

## What would change the decision

Switch only if, on at least three repositories not used here, "broken" flags are at least 80% confirmed, find at least
10% of reworded comments, and include a real cross-file case. Held-out results are 45%, 3% and none.
Adopt the improved key if a live agent accepts at least as many real stale comments per call as today. That is unmeasured.

## Limits

The claim engine covers TypeScript and JavaScript only and has no type information, so `obj.method()` is not followed.
Non-relative imports resolve only to workspace package roots. Overloads are not scored. Agent quality, cost in money,
external mode, other languages and files over a few thousand lines were not measured.

## Run it

Needs Node 22.19 or later and the repository's dependencies. Replays also need `git` and a bare clone of a public project.

```sh
node --test experiments/PORT-4043/engine.test.ts
node experiments/PORT-4043/cli.ts experiments/PORT-4043/demo/before experiments/PORT-4043/demo/after
node experiments/PORT-4043/shipped-cli.ts
node experiments/PORT-4043/replay.ts hono.git 4e045df87f25992af6ec0be559f1e372ca10a382 1600
node experiments/PORT-4043/replay.ts got.git 4167819633e1f340d1279e35a9996676dcbbc35f 1600
node experiments/PORT-4043/replay.ts query.git 40991b1632e48d50b43c0016fdf4253bd78bc62e 1600
node experiments/PORT-4043/mutate.ts query.git 40991b1632e48d50b43c0016fdf4253bd78bc62e
```

The clones were made with `git clone --bare --single-branch --depth 1200`; the depth sets how many commits are replayed.
