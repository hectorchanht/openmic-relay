---
created: 2026-12-29
class: drift
severity: medium
source: .planning/audits/drift-2026-12-29.md (finding 1)
repo: hectorchanht/openmic-relay
---

# Retry the last journal write after the last socket closes

`alarm()` in `src/relay.js:138` catches a failed snapshot and re-arms only when a socket is open. Re-arm after a failure too, with a growing delay so a long storage outage does not keep the object busy.

## Done when

The `todo` mark is removed from "a failed final journal write is retried after the last socket closes" and the test passes.
