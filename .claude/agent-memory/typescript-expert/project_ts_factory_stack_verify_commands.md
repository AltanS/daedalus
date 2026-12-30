---
name: ts-factory-stack-verify-commands
description: The verification commands that work in ts-factory-stack, and what the pre-push gate does and does not run
metadata:
  type: project
---

In `ts-factory-stack`, verify with:
`bun run lint`, `bun run typecheck`, `bun run test:unit`.

- `bun run typecheck` is `react-router typegen && tsc` (tsc has `noEmit` in tsconfig).
- `bun run test:unit` is `bun test tests/unit` — it runs
  ONLY `tests/unit/`. Tests use `bun:test`, not vitest or `node:test`.
- `.githooks/pre-push` is the only gate: lint → typecheck → unit → content:validate → build.
  It deliberately excludes `tests/integration/`, whose cases all self-skip unless
  `TEST_API_KEY` is set and a server listens on :3456.

**Why:** there is no cloud CI (a job-scoped GITHUB_TOKEN cannot read the private
`@sprqvntrs/*` packages), so a local green push IS the signal.
**How to apply:** run all three before reporting any TypeScript work complete here.
Related: [[ts-factory-stack-integration-self-skip-guard]], [[oxlint-anti-slop-patterns]].
