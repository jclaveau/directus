---
name: feedback_directus_no_consumer_data_in_fork_memories
description: this fork's repo is public, so nothing in it (memories, code comments, tests, fixtures, commits, PRs) refers to a consumer, not even by name; a consumer's facts go to its own private repo
metadata:
  type: feedback
---

jclaveau/directus is a **public** repo and `.agents/` is committed. The whole repo holds
only what the fork itself does: no consumer's name, host, service, table, account, env
value, repo path or issue/PR number, in a memory, a code comment, a test, a fixture, a
commit message or a PR. They live in the consumer's private repo,
`<consumer>/.agents/auto-memory/`.

| fact | where |
|---|---|
| `kill_timeout` must exceed `SERVER_SHUTDOWN_TIMEOUT` | here |
| the `kill_timeout` a consumer sets | consumer repo |
| a `statement_timeout` set on the role shadows one set on the database | here |
| prod PG service name, hosting project/env, hostnames | consumer repo |
| accounts, hooks' behaviour, table names of the consumer | consumer repo |
| a measured prod number that explains a fork design (heap peak, 2700 events lost) | here, as "a consumer's prod", no names |

A test or a comment states the shape it covers ("a junction row naming its child by its
fields"), not who has it.

A consumer's prod DB stays SELECT-only from any session, this one included; the how-to
is in the consumer repo.

**Why:** jean, 2026-10-22, on the #624 review: consumer-specific data must not sit in the
fork's memories, for security. Widened 2026-12-20: "no reference to the consumers in the
repo". The fork is public; the consumer is private.

**How to apply:** before writing here, strip the reference or write it in the consumer's
repo. Every review checks the added lines for one. Older files and commits on
`v11.10.1-hhh-dev` still carry some: out of scope for now (jean, 2026-12-20). Don't sweep
them, don't report them as a finding, don't propose the PR again.
