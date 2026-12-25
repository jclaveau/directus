---
name: project_directus_rate_limiter_redis_prefix_collision
description: Every RATE_LIMITER_* limiter on redis shares rlflx:<ip> unless it sets its own key prefix — #782 auth limiter got rlflx-auth, registration got rlflx-registration (67 A)
metadata:
  author: Jean Claveau
  type: project
---

rate-limiter-flexible's default prefix is `rlflx`, and only `RATE_LIMITER_AUTH_KEY_PREFIX` (`rlflx-auth`) and `RATE_LIMITER_REGISTRATION_KEY_PREFIX` (`rlflx-registration`) have a default. Two limiters on the redis store count on the same key `rlflx:<ip>`.

**Why:** #782 autoreview finding 17: the new auth limiter shared the key with `RATE_LIMITER`; after 25 ordinary requests an IP's next SSO login got 429. Fixed: `RATE_LIMITER_AUTH_KEY_PREFIX` defaults to `rlflx-auth` (red `17d3f65ecf`, fix `5b7cb735a3`, test in `packages/env/src/constants/defaults.test.ts`). Finding 20 (pre-existing: `RATE_LIMITER` vs `RATE_LIMITER_REGISTRATION` collide the same way) was disclosed, then fixed by ruling 67 A: `RATE_LIMITER_REGISTRATION_KEY_PREFIX` defaults to `rlflx-registration` (`d3e7d26db1`).

**How to apply:** any new limiter gets its own default `*_KEY_PREFIX` plus a defaults test. Ruled 2026-12-02 and built in `d3e7d26db1`: 65 (auth default points 100), 66 A (callback over budget redirects to `/admin/login?reason=REQUESTS_EXCEEDED`).
