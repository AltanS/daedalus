---
name: ts-factory-stack-integration-self-skip-guard
description: A unit test enforces that every tests/integration case self-skips on TEST_API_KEY; do not add an unguarded case there
metadata:
  type: project
---

`tests/unit/integration-tests-self-skip.test.ts` reads every `*.test.ts` under
`tests/integration/` and asserts the count of `it`/`test` declarations equals the
count of `.skipIf(...)` guards mentioning `TEST_API_KEY`. It also fails if enumeration
finds zero files.

**Why:** the pre-push gate never runs `tests/integration/`, so an unguarded case
there would be executed by nothing while the suite looks green.
**How to apply:** any new integration case needs
`it.skipIf(!TEST_API_KEY)(...)`. If a test needs no live
server, put it in `tests/unit/` instead. Related: [[ts-factory-stack-verify-commands]].
