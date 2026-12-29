---
created: 2026-12-29
class: drift
severity: low
source: .planning/audits/drift-2026-12-29.md (finding 11)
repo: hectorchanht/openmic-relay
---

# Update ws and declare it for the tests

`npm audit` reports GHSA-37g9-w4hg-h9qr (high) for `ws` 7.5.13. Only the tests load it. `npm audit` says `npm audit fix` resolves it. `test/client-put.cjs:2` also needs `ws` declared in `devDependencies`.

## Done when

`npm audit` reports no high advisory and `npm test` passes.
