---
name: reference_directus_users_me_swallows_forbidden
description: GET /users/me with ONE field the policy can't read answers 200 {data:{id}} (upstream swallows the ForbiddenError) — a front adding a field before its permission is applied looks like a wiped profile
metadata:
  author: Jean Claveau
  type: reference
---

`GET /users/me?fields=…,identities.user_info` where any requested field (even a nonexistent `emails.foo_nonexistent`) is refused → **200 `{data:{id}}`**, everything else dropped. Upstream quirk (`api/src/controllers/users.ts` ~129, ForbiddenError on `/users/me` caught), not fork-made.

**Why:** 2026-12-16 Planner f7bb839b added `user_info` to the profile query; local DB lacked the schema-sync permission row → front got an empty user → `MissingStudentProfileError` → POST `/enrolling/student-profile` → 400 (exists). Looked like a wiped user/student profile; DB was intact.

**Decision (2026-12-16, jean "follow your reco"):** fork fixes it — option A: keep the `{id}` 200 fallback only when every asked field is `id` or `*` (absent = `*`), so a user with no read on directus_users still learns their id; any other refusal rethrows the 403 naming the field (same as `/users/:id`). Shipped in PR #772: test commit 65ec9e6162 (`users.test.ts` GET /me + `tests/blackbox/tests/db/routes/users/me-refused-field.feature`), fix in the next commit. On the fork, /me now refuses; upstream Directus still swallows.

**How to apply:** "profile vanished" after a field was added to a `/users/me` query → first check the read permission lists that field (apply schema-sync row, e.g. targeted update of the permission row) before suspecting data loss. Ship the permission before (or with) the front query, or fall back gracefully. Read-only DB queries + API log timeline (when the request began carrying the field) pinpoint it.
