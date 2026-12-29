---
created: 2026-12-29
class: drift
severity: medium
source: .planning/audits/drift-2026-12-29.md (finding 2)
repo: hectorchanht/openmic-relay
---

# Store the import marker after the imported souls

`maybeImport()` in `src/relay.js:340-343` writes the marker, then the souls. Swap them. Fix before anyone sets `GUN_IMPORT_URL` again.

## Done when

The `todo` mark is removed from "an import that could not be stored is fetched again on the next boot" and the test passes.
