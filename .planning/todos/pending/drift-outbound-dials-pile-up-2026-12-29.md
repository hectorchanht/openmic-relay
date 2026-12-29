---
created: 2026-12-29
class: drift
severity: medium
source: .planning/audits/drift-2026-12-29.md (finding 3)
repo: hectorchanht/openmic-relay
---

# Do not dial a peer that is already being dialled

`dialOutbound()` in `src/relay.js:218` checks `outbound`, which is filled only on open. Track dials in progress and pending redials as well. Fix before anyone sets `GUN_PEERS` again.

## Done when

The `todo` mark is removed from "a peer that is still connecting is not dialled again" and the test passes. The two redial tests still pass.
