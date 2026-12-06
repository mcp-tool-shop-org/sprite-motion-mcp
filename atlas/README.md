# sprite-motion-mcp: how it works

Mapped at 2026-12-06 from commit 717973b by Atlas 1.28.0.

## What this is

7 parts, mostly Python (7 files), TypeScript (3), JavaScript (1) and shell (1). Work enters through 2 doors; the busiest is sprite-motion-mcp, which reaches 1 part. People run sprite-motion-mcp.

## What changed since 2026-12-05 (76aa4da)

- test is a new part, drawn from `test/**`.
- 1 file added and 4 changed content, across 3 parts.

## What comes in

1. **sprite-motion-mcp** (a command people run). Runs src/index.ts.
2. **Atlas.** On a pull request to main except when only **/*.md changes; on a push to main except when only **/*.md changes; or by hand. Runs no file this map can see.

## What happens through sprite-motion-mcp

1. The command runs src/index.ts in src.

## Who reads the results

sprite-motion-mcp writes nothing this map can see.

## The other doors

**Atlas** runs no file this map can see.

## What breaks what

No part is imported by another part, and no part sits on the path of two doors.

## What tends to change together

No two source files changed together often enough to name.

Window: 180 days; a pair counts from 3 shared commits, since the window holds fewer than 30 qualifying commits.

## What no test touches

- **pipeline** is imported by no test.

src is touched by tests only through a spawn: a test runs its files as a child process.

test/server.test.js runs in no workflow.

## Written but never read

No place this map can see is written, so none goes unread.

## Helpers that look duplicated

No two parts export a helper that looks alike.

## Generated, never hand-edited

Nothing in this repository writes to a tracked place this map can see.

## Hand-authored

People write .github/, docs/ and the repository root. The data in poses/ is written by no code this map names; 3 writes with paths built at run time may land here.

## Where to start

src/index.ts → src/run.ts → src/config.ts

Read those in order to follow one run of sprite-motion-mcp end to end.

## What this map cannot see

- 3 writes and 3 reads use paths built at run time and are not named here.
- 5 writes and 4 reads go to a path their caller passes, not to this repository.
- 3 commands are built at run time and not followed.
- Statistics confidence is low: fewer than 30 qualifying commits in the window, and fewer than 25 source files reach 10 revisions.

Regenerate with `npx --yes @dogfood-lab/atlas map`.
