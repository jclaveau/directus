---
name: project_directus_graphql_nests_relation_as_id
description: GraphQL system mutations send a many-to-one key as a null-prototype { id }, so a service comparing or typeof-checking the raw `user` misses it; read it with readWrittenUserId(s)
metadata:
  author: Jean Claveau
  type: project
---

A GraphQL create on `directus_user_emails` / `directus_user_identities` carries `user` as a null-prototype `{ id: '<key>' }`, not a string. REST sends the string.

**Why:** two bugs in fork #772 came from it: the fresh-proof gate (`typeof user === 'string'` filter) skipped the GraphQL write (189 A bypass), and `checkUniqueEmails` compared the raw `user` to the holder's key, so an own address read "already linked to another account" instead of "already an address of this account". The helpers `readWrittenUserIds` / `readWrittenUserId` in `api/src/auth/utils/reauthentication.ts` unwrap both shapes.

**How to apply:** any service hook reading `user` (or another relation key) from a payload must go through the helper. A unit test must send the null-prototype `{ id }` shape, seen red first. Mutation shapes: `primary`/`verified` are `Boolean!`; a non-reader's mutation returns Boolean (no selection) and `user` is `ID!`.
