# Sources

All sources were read on 25 December 2026 without signing in. The project commit is
`a12ac3be2d8b90a0efbd41c1626f0fe48ba696bf` (main, 19 December 2026).

## Project

| Claim                                                           | Source                                                                                                                   |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Version 1.0.0-rc.18, engine pin 1.0.0-rc.28                     | `package.json`                                                                                                           |
| Runs from a source checkout, needs Node 22.19 or later and pnpm | `README.md`, Quickstart                                                                                                  |
| Inline and external modes                                       | `docs/concepts/modes.md`, `docs/reference/cli.md`                                                                        |
| Commit date                                                     | File times in `https://codeload.github.com/smithersai/smithers-comments/tar.gz/a12ac3be2d8b90a0efbd41c1626f0fe48ba696bf` |
| Three pull request refs                                         | Ref listing of `https://github.com/smithersai/smithers-comments`                                                         |
| 63 of 63 tests                                                  | `pnpm exec vitest run`, run for these videos, recorded in `data/repository.json`                                         |
| 179 comments, 0 diagnostics                                     | `check --offline --no-cache` on the project itself, recorded in `data/evidence.json`                                     |
| Comment ids                                                     | `src/Lexer.ts`, `lexComments`; `src/Extract.ts`, `makeStableId`                                                          |
| Code region                                                     | `src/Anchor.ts`, `extractCodeRegionFromLines`                                                                            |
| Cache key                                                       | `src/Cache.ts`, `computeCacheKey`                                                                                        |
| Flow, and the earlier cache test                                | `src/Flows.ts`, `commentVerdictNode` and `runCheckRepository`                                                            |
| One command per agent verdict                                   | `src/Agent.ts`, `commandAgentLayer`                                                                                      |

Code excerpts in the engineering video come from these files (MIT licence, Smithers).

## Registries

Raw values are in `data/market.json`.

| Claim                                               | Source                                         |
| --------------------------------------------------- | ---------------------------------------------- |
| `smithers-comments` returns 404                     | `https://registry.npmjs.org/smithers-comments` |
| 19 versions of `@smthrs/flows` since 9 October 2026 | `https://registry.npmjs.org/@smthrs%2fflows`   |
| eslint-plugin-jsdoc, eslint-plugin-tsdoc, typedoc   | `https://registry.npmjs.org/<name>`            |
| pydoclint, darglint                                 | `https://pypi.org/pypi/<name>/json`            |

The window for release counts is 26 September to 25 December 2026. The 19 engine versions include
the placeholder `0.0.0-stage`.

## Not available

- Stars, forks, issues and pull request state: the GitHub API refused access from the capture environment.
- npm download counts for the neighbouring tools: `api.npmjs.org` was not reachable.
- Outside users: no figure was found in the README or docs. This is not proof that there are none.
