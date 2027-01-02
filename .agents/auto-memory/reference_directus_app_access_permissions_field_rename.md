---
name: reference_directus_app_access_permissions_field_rename
description: renaming or moving a system-collection field must also update packages/system-data app-access-permissions.yaml, which lists granted fields by name; a missed one refuses non-admins only
metadata:
  author: Jean Claveau
  type: reference
---

`packages/system-data/src/app-access-permissions/app-access-permissions.yaml` grants
app users system fields **by name**. A field rename that misses it breaks only
non-admins (admins bypass permissions).

**Why:** #772 renamed the identities column `email` → `provider_email`; the SSO-row
read grant still listed `email`, so a non-admin was refused their identities panel and
mention search. Build CI was green; the autoreview found it (fixed `a02ba9b59f`).

**How to apply:** on any system field or identity-kind rename, grep that yaml for the
old name, its `permissions` filters included (`_eq:` / `_neq:`), and pin it in
`api/src/permissions/lib/app-minimal-identity-permissions.test.ts` or a sibling. Dev
api needs a rebuild: [[project_directus_system_data_stale_dist]].
