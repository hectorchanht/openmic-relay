---
created: 2026-12-29
class: drift
severity: medium
source: .planning/audits/drift-2026-12-29.md (finding 4)
repo: hectorchanht/openmic-relay
---

# Add wrangler as a dev dependency

`npm run dev` fails after `npm install`: `wrangler: command not found`. Add wrangler 4 to `devDependencies` with the lockfile, and drop the separate install step in `.github/workflows/test.yml:20`. The deploy command `npx wrangler deploy` will then use the locked version.

## Done when

On a clean clone, `npm ci` then `npm run dev` starts the relay, and CI is green without the extra install.
