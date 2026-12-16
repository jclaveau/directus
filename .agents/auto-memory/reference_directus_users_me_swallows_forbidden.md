---
name: reference_directus_users_me_swallows_forbidden
description: GET /users/me with ONE field the policy can't read answers 200 {data:{id}} (upstream swallows the ForbiddenError) — a front adding a field before its permission is applied looks like a wiped profile
metadata:
  author: Jean Claveau
  type: reference
---

`GET /users/me?fields=…,identities.user_info` where any requested field (even a nonexistent `emails.foo_nonexistent`) is refused → **200 `{data:{id}}`**, everything else dropped. Upstream quirk (`api/src/controllers/users.ts` ~129, ForbiddenError on `/users/me` caught), not fork-made.

**Why:** 2026-12-16 Planner f7bb839b added `user_info` to the profile query; local DB lacked the schema-sync permission row → front got an empty user → `MissingStudentProfileError` → POST `/enrolling/student-profile` → 400 (exists). Looked like a wiped user/student profile; DB was intact.

**How to apply:** "profile vanished" after a field was added to a `/users/me` query → first check the read permission lists that field (apply schema-sync row, e.g. targeted update of the permission row) before suspecting data loss. Ship the permission before (or with) the front query, or fall back gracefully. Read-only DB queries + API log timeline (when the request began carrying the field) pinpoint it.
