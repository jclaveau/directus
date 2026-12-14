---
name: project_directus_codeql_rate_limiting_sso
description: CodeQL js/missing-rate-limiting alerts on the SSO routes (#782 #102/#103, base #10/#11/#14/#15) — real on default env, never dismiss with #67's reason; the fix is a limiter in the PR; CodeQL matches only a direct consume(req.x) shape, which rate-limiter-auth.ts is not
metadata:
  author: Jean Claveau
  type: project
---

CodeQL `js/missing-rate-limiting` fires on the SSO start + callback handlers. Moving them (53 A → `api/src/auth/sso-auth-router.ts`) makes the base's 4 open alerts (#10/#11 `oauth2.ts`, #14/#15 `openid.ts`) reappear as 2 "new" ones (#102/#103).

**Why:** alert #67 was dismissed with "app.ts mounts rateLimiterGlobal and rateLimiter for every route". False for the default env: `RATE_LIMITER_ENABLED` and `RATE_LIMITER_GLOBAL_ENABLED` default `false` (`packages/env/src/constants/env-var-declarations.ts:129/137`), `app.ts:369/388` mounts only when enabled. I first recommended dismissing with #67's reason — wrong, caught only by reading the defaults.

**How to apply:**
- Never dismiss these alerts with #67's reason; check the env defaults first.
- jean ruled (2026-12-02): close the gap IN the reviewed PR (#782), not a separate issue. Built: registration limiter on SSO/LDAP register routes (shared per-IP budget with `/register/email`), new `RATE_LIMITER_AUTH_*` (on, 100/60 s since ruling 65, `d3e7d26db1`) on SSO start+callback and SAML; 429 `Too many requests, retry after <n>s.` + `Retry-After`; opt out `RATE_LIMITER_AUTH_ENABLED=false`.
- CodeQL DOES model rate-limiter-flexible (`RateLimiterFlexibleRateLimiter` in `MissingRateLimiting.qll`), but only one shape: the route handler function itself calls `.consume(<req.prop>)` on a `new RateLimiter*()` imported from `rate-limiter-flexible`. `rate-limiter-auth.ts` breaks it 3 ways: `consume` sits in `spendAuthBudget`, not the handler; its key comes from `getIPFromReq(req)`, not a `req` property read; the instance comes from the `createRateLimiter()` factory; plus the exported `let` starts as a no-op and is reassigned under an env `if`. So #102/#103 stayed open after the fix (now `sso-auth-router.ts:98`/`:133`). Checked 2026-12-14 against github/codeql main.
- jean ruled (2026-12-02): DISMISS #102/#103 as false positive once the limiter is on those routes by default, the reason naming `checkAuthRateLimit`, `RATE_LIMITER_AUTH_*` default on, the mount line. A dismissal is fine when the route IS limited by default; #67's reason was wrong only because it was not. Done: #102/#103 dismissed false positive, naming `checkAuthRateLimit` / `checkCallbackRateLimit`.
- Existing limiters: `rate-limiter-registration.ts` (default on, 5/60 s, email register only before this) and `loginAttemptsLimiter` (per user id, suspends the account, not per IP) — neither covered SSO.
- The consumer's own limiter settings are consumer data: never in this public repo ([[feedback_directus_no_consumer_data_in_fork_memories]]).
- A new import shifts the handlers one line: CodeQL re-reports the SAME two alerts as new ids (#104/#105 after #102/#103). Dismiss them under the same go, same reason; the check stays red until the next push re-runs CodeQL (2026-12-02).
- #76 (`GET /users/identities/verify-email`, no limiter): dismissed won't fix, ruling 69 now — the JWT is verified before any DB read, a forged token is refused whatever the request count; upstream's sibling `/users/register/verify-email` has no limiter either.
- Rule 64 (SAML register at the ACS spends the registration budget): ruled 64 A 2026-12-02.
- #106 (2026-12-02): ruling 70 A swapped the start route to `checkCallbackRateLimit` → same alert re-numbered a third time. Auto mode REFUSES the dismiss call ("undermining oversight") even with the earlier go: it does not stretch to a new id. Explain it to jean and wait for a per-alert go; he gave it ("go for the dismiss"), then it ran.

**Custom query (jean's pick, 2026-12-14):** `.github/codeql/directus-queries/MissingRateLimiting.ql` (keeps the stock id `js/missing-rate-limiting` plus tag `scalabus`, so past dismissals still apply; a new id re-raised every dismissed alert, run of 15cc2abe23) is the stock query plus a `RateLimitingMiddleware` subclass matching the imports of the default-on limiters (`rate-limiter-auth.js` default + `checkCallbackRateLimit`, `rate-limiter-registration.js` default + `checkRegistrationCallbackLimit`); `codeql-config.yml` excludes the id then includes `tags contain: scalabus` (the later filter wins). The stock query reports the limiter argument ITSELF as a handler "performing authorization" (alerts sit on the `checkAuthRateLimit,` line), so the copy also drops an alert located on a limiter access. A new default-on limiter, or a renamed import path, must be added there or its routes flag again. `rateLimiter`/`rateLimiterGlobal` stay out on purpose (off by default). Never compiled locally (no codeql CLI on the box): the PR's CodeQL run is the test.
