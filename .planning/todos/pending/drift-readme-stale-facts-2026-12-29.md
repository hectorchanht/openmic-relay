---
created: 2026-12-29
class: drift
severity: low
source: .planning/audits/drift-2026-12-29.md (finding 7, 8, 10)
repo: hectorchanht/openmic-relay
---

# Correct stale facts in the READMEs and comments

In both READMEs: migration tag `v1` is `v2`; `npm test` also runs the journal, import and outbound dial checks; the app link `openmic` is now `openq`; the import path is `gun/gun.js`. In comments: `src/relay.js:15-16` says dialling syncs a peer's graph, but only `GUN_IMPORT_URL` carries old data; `test/upstream.cjs:2-3` says `/export` is still to land.

## Done when

Each statement matches the code, in both languages.
