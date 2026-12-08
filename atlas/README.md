# sprite-motion-mcp: how it works

Mapped at 2026-12-08 from commit 5e5e15b by Atlas 1.28.0.

## What this is

7 parts, mostly Python (13 files), TypeScript (8), JavaScript (1) and shell (1). Work enters through 4 doors; the busiest is CI, which reaches 4 parts. People run sprite-motion-mcp.

## What changed since 2026-12-06 (717973b)

- test now imports pipeline.
- test now imports src.
- CI (.github/workflows/ci.yml) is a new door. It starts on a pull request to main; on a push to main touching 12 paths; or by hand. It runs src/index.ts, test/server.test.js, tests/ and 2 more. It builds src/. It checks vitest.config.ts.
- OpenSSF Scorecard (.github/workflows/scorecard.yml) is a new door. It starts on a `branch_protection_rule` event; on a schedule (`37 18 * * 4`), Thursday at 18:37 UTC; or by hand. It runs no file this map can see.
- poses/ is now read by tests/test_pipeline.py.
- poses/*.json is now read by tests/test_pipeline.py.
- tsconfig.json is now read by tsconfig.test.json.
- And 2 more new writers and readers of places.
- 16 files added and 15 changed content, across 5 parts.

## What comes in

1. **CI.** On a pull request to main; on a push to main touching 12 paths; or by hand. Runs src/index.ts, test/server.test.js and tests/; builds src/; checks vitest.config.ts.
2. **Atlas.** On a pull request to main except when only **/*.md changes; on a push to main except when only **/*.md changes; or by hand. Runs no file this map can see.
3. **OpenSSF Scorecard.** On a `branch_protection_rule` event; on a schedule (`37 18 * * 4`), Thursday at 18:37 UTC; or by hand. Runs no file this map can see.
4. **sprite-motion-mcp** (a command people run). Runs src/index.ts.

## What happens through CI

1. The workflow runs src/index.ts in src and test/server.test.js and tests/ in test; it builds src/ in src; it checks vitest.config.ts in the repository root.
2. That reaches pipeline (4 files).

## Who reads the results

CI writes nothing this map can see.

## The other doors

**Atlas** runs no file this map can see.

**OpenSSF Scorecard** runs no file this map can see and uploads a SARIF report to code scanning.

**sprite-motion-mcp** (a command people run) runs src/index.ts.

## What breaks what

- **pipeline** is imported by 1 part (test) and sits on the path of 1 door.
- **src** is imported only from tests, by 1 part (test), and sits on the path of 2 doors.

## What tends to change together

No two source files changed together often enough to name.

Window: 180 days; a pair counts from 3 shared commits, since the window holds fewer than 30 qualifying commits.

## What no test touches

Every code part is imported by at least one test.

## Written but never read

No place this map can see is written, so none goes unread.

## Helpers that look duplicated

No two parts export a helper that looks alike.

## Generated, never hand-edited

Nothing in this repository writes to a tracked place this map can see.

## Hand-authored

People write .github/, docs/ and the repository root. The data in poses/ is written by no code this map names; 4 writes with paths built at run time may land here.

## Where to start

.github/workflows/ci.yml → src/index.ts → src/server.ts → src/run.ts → src/config.ts

Read those in order to follow one pull request end to end.

## What this map cannot see

- 1 import could not be resolved: `tests/test_fuzz_corpus.py` imports a path built at run time.
- 4 writes and 5 reads use paths built at run time and are not named here.
- 3 writes and 6 reads go to a path their caller passes, not to this repository.
- 4 commands are built at run time and not followed, 1 of them in tests.
- Statistics confidence is low: fewer than 30 qualifying commits in the window, and fewer than 25 source files reach 10 revisions.

Regenerate with `npx --yes @dogfood-lab/atlas map`.
