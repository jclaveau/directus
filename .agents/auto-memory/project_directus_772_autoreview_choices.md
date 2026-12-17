---
name: project_directus_772_autoreview_choices
description: jean's rulings (2026-12-16) on the choices of PR #772's autoreview of 0165f94952 (comment 7768266874), plus 13 and account recovery; all ruled
metadata:
  type: project
---

Autoreview of 0165f94952, results comment
https://github.com/jclaveau/directus/pull/772#issuecomment-7768266874 (Rules 1-12).

- 1 A — a redirect off PUBLIC_URL (`/\evil.io`) is refused.
- 2 — custom: the role syncs from a provider ONLY on register (the identity that
  created the account); a comment at that seam says this may change with PR #749.
- 3 A — Studio opens the proof dialog on `?reason=REAUTHENTICATION_REQUIRED`.
- 4 A widened — an SSO answer with no fresh `auth_time` proves nothing, whatever the
  protocol: oauth2 (no prompt/max_age/auth_time at all) AND openid without
  `auth_time` are refused 403 REAUTHENTICATION_REQUIRED; the "trusted with its
  prompt=login" branch of sso-identity.ts goes. Probed 2026-12-16 with a dev Google
  client: prompt=login&max_age=0, with or without claims, asked no password, sent no
  auth_time, answered prompt=none; Google docs: "Google does not support Google
  Account reauth requests"; auth_time only for a published+verified app with
  "Session age claims" on. An openid provider sending a fresh auth_time still proves.
- 13 A amended — no password at sign-up; the "Confirm it is you" dialog (Studio +
  consumer front) reads `GET /users/me?fields=password` (concealed: `**********` or
  null); null → no password input, a banner "For your security, set a password
  first" + a button sending POST /auth/password/request to the primary address.
  No API change. The reset mail sets the password, the only proof of an SSO-only
  user. The consumer grants its role read on its own `password` field.
- Recovery (wrong address + forgotten password) is the consumer's responsibility,
  nothing in the fork.
- AUTH_*_REQUIRE_VERIFIED_EMAIL off is oos (#798): a consumer MUST turn it on.
- 5 A — the flow cookie stops carrying the raw session token; Secure flag.
- 6 A — the proof survives a refresh mid round trip; key = a stable session id
  carried through rotation (not a token hash, which a refresh changes) — proposed.
  Ruled 2026-12-17 "6 A": the column is `directus_sessions.login_id`, copied on
  every refresh; the proof is looked up by it.
- 14 A (2026-12-17) — the "Confirm it is you" dialog drops oauth2 providers
  (they always end 403 after 4 A); 13 A's "set a password first" is the proof left.
- 7 A — GraphQL users_register_verify spends the auth budget, as REST.
- 8 A — migration down() reverts provider/external_identifier fields and rules.
- 9 A — "Write to the administrator" gets its own env var; no link when unset.
- 10 B — preview keeps gmail, registration closed on the preview.
- 11 A — POST /users/me/tfa/generate spends the login budget.
- 12 A — the SDK follows in PR #772.

**Why:** settled in chat after the autoreview; not yet built (2026-12-16).
**How to apply:** build these as tests-first then fix on #772; all ruled.
Related: [[project_directus_772_merge_gate]],
[[project_directus_mail_links_front_decision]].
