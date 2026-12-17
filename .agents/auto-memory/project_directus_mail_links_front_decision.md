---
name: project_directus_mail_links_front_decision
description: Mail links / redirects move off /admin (PR #772, 2026-12-16) — 1 A one env var per front page, 2 A unset var fails the boot unless USER_URLS_FALL_BACK_TO_ADMIN (default off), 2 A (follow-up) /admin/verify-email kept, linked only under the switch, test pages from a test extension
metadata:
  author: Jean Claveau
  type: project
---

Ruled by jean 2026-12-16 on the mail-links proposal (no build go yet):

- **1 A:** one env var per front page: `USER_RESET_PASSWORD_URL`,
  `USER_VERIFY_EMAIL_URL`, `USER_ACCEPT_INVITE_URL`, `USER_LOGIN_URL`,
  `USER_ACCOUNT_URL`. A request URL (`reset_url`, `verification_url`,
  `invite_url`) still wins under its allow list; the var's own URL is allowed
  too. SSO and rate-limit redirects go to `USER_LOGIN_URL?reason=…`.
- **2 (jean's own option) + 2 A:** an unset page var fails the boot naming it,
  unless `USER_URLS_FALL_BACK_TO_ADMIN: true` (then the upstream `/admin/...`
  default). The switch is off by default; the boot log names both:
  `USER_RESET_PASSWORD_URL is required, or USER_URLS_FALL_BACK_TO_ADMIN: true`.
- **3 A:** the fork's `/admin/verify-email` app page goes; blackbox points the
  five vars at pages of a test extension.
- **4 (staff mails: mention, export, notification):** follows the switch: off
  → no link, on → their `/admin` link (proposed, jean didn't object).

Build follow-ups, jean 2026-12-16 (after build 962a2f7aa0):

- **Style gate 1 A:** `35005aaff3` kept: `lint-added-lines.mjs` diffs with
  `--diff-algorithm=histogram` (Myers flagged 7 untouched lines, one upstream).
- **Verify page 2 A (ruled 2026-12-16):** 3 A
  above is reversed: `/admin/verify-email` comes back, linked only when
  `USER_URLS_FALL_BACK_TO_ADMIN` is on (admin-only instance: staff verify an
  address there). Why my 3 A reason ("no mail links to it") died with the switch.
- **Logo 3 A:** default mail logo = the Scalabus PNG (`directus-white.png`)
  embedded in the mail (cid), not an `/admin/img/...` URL (404 on the Api);
  `project_logo` still wins when set.
- **4 OOS:** `ROOT_REDIRECT` default `./admin` untouched (consumer sets its env);
  one line in #772 risks. `/admin/shared` stays (#657), `env-stub.liquid` too.
- **5:** staff export mail keeps upstream text exactly, link inline on one
  line; switch off → no link.

Why: [[feedback_directus_never_send_users_to_admin]] (Api runs
`SERVE_APP=false`, `/admin` is a 404 there). Planner side: front reset-password
page, a logged-out account page, the five vars on the Api env (jean's Railway
call).
