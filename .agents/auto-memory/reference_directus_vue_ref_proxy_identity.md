---
name: reference-directus-vue-ref-proxy-identity
description: In the Vue app, a ref's reactive proxy never === the raw object it was built from; compare by id (bit the Verify Address dialog, 225 B)
metadata:
  author: Jean Claveau
  type: reference
---

`user-identities.vue` guarded "dialog still open on the same address" with `ref.value === emailRow`. The ref holds a reactive proxy, the row is the raw object: never equal, so the provider list was always dropped and no provider button ever showed (fixed in `2e61b43bea`, compare `.id`).

**Why:** caught only because the unit test "offers the linking providers hosting the address's mail" ran in CI; looked like a test mistake first.

**How to apply:** any app guard comparing a stored ref to an object from props/lists compares ids, never `===`. Also: Planner's profile page (`apps/quasar/.../AccountIdentities.vue`) is its own Quasar UI and its API is a pinned `@directus/api`; a fork admin-app change does not show there.
