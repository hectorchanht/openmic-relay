---
created: 2026-12-29
class: drift
severity: medium
source: .planning/audits/drift-2026-12-29.md (finding 5)
repo: hectorchanht/openmic-relay
---

# Stop npm test from deleting local state

`test/relay.test.cjs` overwrites and deletes `.dev.vars` (lines 39-40, 124, 130) and deletes `.wrangler` (line 109). Use a temporary folder with wrangler's `--persist-to`, and pass the variables with `--var` or a temporary env file.

## Done when

A `.dev.vars` and a `.wrangler` folder made before `npm test` are unchanged after it.
