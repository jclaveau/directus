---
name: project_directus_red_proof_wrong_reason_throwaway_pr
description: Red proof in CI can be red for the WRONG reason (undeclared env var refuses boot, rest suite stops at first failure) — make the tests-only commit reach the finding; no throwaway PR; plus the blackbox sequential-gate bug
metadata:
  author: Jean Claveau
  type: project
---

A tests-only commit can be red without proving the tests. Seen on #782 rate limiters (`74796f443b`):
- Blackbox: every shard refused to boot (`"RATE_LIMITER_AUTH_ENABLED" is under the core prefix "RATE_LIMITER_", but core declares no such variable`) — the new scenarios never sent a request.
- Rest suite: `defaults.test.ts` failed first, the run stopped, SAML tests never ran.
- Fix commit then failed too: a blackbox oauth2 provider needs `AUTH_<P>_REQUIRE_VERIFIED_EMAIL=false` to boot; a fake kit lacked the new function.

**Why:** "red" must be red for the finding's reason; a boot refusal or an early stop is not.

**How to apply:**
- Declare new env vars in the tests-only commit when the shared blackbox config uses them, so the red reaches the requests.
- For what stays unproven: NO throwaway PR (jean 2026-12-02: "stop creating prs for review fixes", [[feedback_review_fixes_stay_in_the_reviewed_pr]]). A unit-only proof may run from a pushed branch `v11.10.1-test/<n>-red-proof` with no PR (push runs Check incl. rest suite), deleted after. Blackbox only runs on a PR, so a blackbox red that the tests-only commit can't reach is disclosed in the report, not proved. (#783 was the one throwaway PR, before this ruling.)
- A blackbox scenario stops at its first failing row: put the row you must see red FIRST in the scenario, a later row (SAML ACS on 68 A) is never reached. The rest job stops at the first failing package, so keep the tests-only commit's other packages green (68 A: the SAML unit test did run, nothing before it failed).
- The agent's "CI clean" is not a check: read the check-runs yourself (the 7-renames agent reported no failure while CodeQL was red).
- Blackbox sequential gate (`tests/blackbox/setup/sequential-gate.ts`): a `before` file must wait only for earlier `before` files; a fully `@skip`ped suite reports done at once and let `common.test.ts` start mid-seed (19 × 403 on shard 2, existed on base). Fixed `ae20802e67`.
- An autoreview pushing onto the builder's branch: tell the builder to read its result from the newer head and not count the autoreview's intended red as its own.
