---
name: project_directus_bb_spawn_stdio_ignore
description: A blackbox helper that spawns a Directus instance with piped, unread stdio stalls the server ~5 min once the pipe fills; use stdio 'ignore'
metadata:
  author: Jean Claveau
  type: project
---

Spawn every blackbox-side Directus instance with `stdio: 'ignore'`, never the default pipes nobody reads.

**Why:** #772 shard 5 had 4 scenarios (92 C, 82 A', static token, 156 A) hang 60 s each. Cause: unread pipe filled, the server's synchronous log write retried EAGAIN every 100 ms and blocked the event loop (2923 identical DEBUG lines, a 293.6 s PATCH). It looked like a pool leak, but it was not one. `server-log-tee.mjs` still copies every write, so `ignore` loses no logs.

**How to apply:**
- A cluster of identical-duration timeouts plus thousands of duplicate log lines in `blackbox-server-logs-*` means a full pipe. Check it before theorising about pool or transaction leaks.
- Fixed in `query-audit-steps.ts` (`startAuditedInstance`) and `spawned-write-steps.ts`. Model: `cache-fill-pause-ceiling.test.ts:63`.
- Still piped and unread (hazard, not yet fixed): `cache-purge.test.ts:183`, `cache-nested-relation-tags.test.ts:84`, `sso-steps.ts:234`, `cache-last-page-purge.test.ts:50`, `cache-composed-path-scope.test.ts:112`, `cache-o2m-deep-pivot-pin.test.ts:113`, `cache-pending-purge-modes.test.ts:115`.

Related: [[project_directus_blackbox_run_and_logs]]
