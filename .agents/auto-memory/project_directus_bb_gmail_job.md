---
name: project_directus_bb_gmail_job
description: How the `Blackbox (gmail)` CI job works (real SMTP out, IMAP read back) and its gotchas — reader must reselect the mailbox per read, secrets can't gate a job-level if
metadata:
  author: Jean Claveau
  type: project
---

`Blackbox (gmail)` (blackbox.yml, vitest project `gmail`, `tests/blackbox/tests/gmail/gmail-mails.feature`) sends 3 mail kinds through smtp.gmail.com:465 from `CI_GMAIL_ADDRESS` and reads them back over IMAP (imapflow, `\All` mailbox, + a Spam search that fails with "filed as spam"). Recipients `<gmail-user>+<tag>-<run>@gmail.com`; tags stay short (local part ≤ 64 chars). Settled as 220 A / 221 A, see [[project_directus_772_merge_gate]].

**Why:** first CI run failed on 2 of 3 mails. I guessed Spam (wrong). Real cause: the reader opened the mailbox once and reused that view, so mails arriving later never showed; the reset mail only passed because it had landed before the first connect.

**How to apply:**
- A mailbox reader must `getMailboxLock` / `noop` + re-select on EVERY poll, never hold one view. Mails arrive 4-7 s after send.
- A job-level `if` cannot read `secrets.*`: the `setup` job exposes `gmailReady` from a step env, the gmail job tests `needs.setup.outputs.gmailReady`. No secret → job shows skipped, not green.
- Spawned instance output reaches `server-logs/` via the tee even with `stdio: 'ignore'`; server-log artifacts are public and unmasked, so never log the SMTP password (the mailer has no transport logger).
- The gmail project runs `common.test.ts` first (it creates the admin token); a new vitest project needs an entry in `sequentialTestsList` and the `'db' | 'common'` unions widened (sequencer, shard-files, timings-reporter).
- `startOwnInstance` (utils/start-own-instance.ts) is the shared spawn helper; query-audit steps use it too.
- Scenario timeout is 60 s; the mail wait is capped at 45 s.
