---
name: reference_directus_raw_sql_permission_edit_needs_cache_flush
description: A raw SQL UPDATE of directus_permissions on a running local API is not seen, even after a restart; flush the response db (db1) + `<ns>:permissions:*` keys, THEN restart
metadata:
  type: reference
---

`UPDATE directus_permissions SET fields=… WHERE id=<id>` (psql, a local review DB, 2026-12-16)
→ API kept refusing the new field across 3 restarts. Three tiers hold the old answer:

```
Redis db0  scalabus:permissions:raw-permissions-<hash>   withCache, no TTL
Redis db1  scalabus_response:* + scalabus:scoped-cache-*   PermissionsService.readByQuery
process    in-memory tier of the permissions multi cache   refilled from Redis at boot
```

Raw SQL fires no purge, so all three stay stale. What worked, in this order:

```sh
redis-cli -n 1 flushdb                                   # local review Redis only
redis-cli --scan --pattern 'scalabus:permissions:*' | xargs -r redis-cli del
kill <api pid>; pnpm directus start                      # restart LAST
```

Restarting before the purge refills memory from the stale Redis keys. Prefer
`PATCH /permissions/<id>` as admin: it purges on its own. Probe with
`/users/<id>?fields=…` not `/users/me` — /me swallows the 403 before #772
([[reference_directus_users_me_swallows_forbidden]]). See
[[project_directus_permissions_cache_namespace]].
