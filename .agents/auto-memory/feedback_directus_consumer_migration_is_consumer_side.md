---
name: feedback_directus_consumer_migration_is_consumer_side
description: A consumer's old code hitting a removed field or route after a breaking fork change is the consumer's job; never a fork choice, PR bullet or issue
metadata:
  type: feedback
---

When a breaking fork change (a dropped column, a renamed route) makes a consumer's
pre-change code misbehave, e.g. an extension writing `{ email: null }` to
`directus_users` after #772 dropped the column, that is the consumer's to adapt.
Do not raise it as a fork Rule/choice, add a PR Breaking bullet for it, or offer
an issue.

**Why:** jean, 2026-12-01 (#772 Rule 34): "we don't care about this is the
consumer responsability". The column being dropped is the breaking change; how
each consumer's stale payloads behave is not the fork's concern.

**How to apply:** a consumer dist test finding of that kind goes to the
consumer's fix list (its private repo), not into the fork's review or PR.
Related: [[feedback_directus_no_consumer_data_in_fork_memories]].
