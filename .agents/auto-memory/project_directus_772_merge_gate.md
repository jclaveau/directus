---
name: project_directus_772_merge_gate
description: PR #772 (multi-identity) is NOT mergeable until jean's 5-point gate (2026-12-15) is all green — verify-email UX, real mail sender + CI mail tests, naming review, integration coverage, migration run on a consumer dev env
metadata:
  type: project
---

jean, 2026-12-15: #772 and its consumer PR are not mergeable until all five
points are green. CI green alone is not enough.

1. Refine the verify-email UX: the unverified badge and the resend-link action.
2. Send account emails from a real mail account, with real integration tests in
   CI (today the blackbox instances mail to mailpit, tests/blackbox/docker-compose.yml).
3. Check function and endpoint names for blurry prose.
4. Cover as much code as possible with integration (blackbox) tests.
5. Run the migrations (20261127A-add-user-identities,
   20261208A-add-session-last-reauthentication) on a consumer dev env and check
   for no data loss and no auth issue.

**Why:** the PR moves every login onto identities; a gap locks users out, and
CI cannot show that on real data.

**How to apply:** never report #772 as ready while one point is open. Details
that name the consumer live in its private repo, not here.
Related: [[project_directus_multi_identity_rulings]].
