---
name: project_directus_rate_limiter_redis_prefix_collision
description: Every RATE_LIMITER_* limiter on redis shares rlflx:<ip> unless it sets its own key prefix — #782 auth limiter got rlflx-auth; RATE_LIMITER and RATE_LIMITER_REGISTRATION still collide (disclosed)
metadata:
  author: Jean Claveau
  type: project
---

rate-limiter-flexible's default prefix is `rlflx`, and no `RATE_LIMITER_*_KEY_PREFIX` has a default. Two limiters on the redis store count on the same key `rlflx:<ip>`.

**Why:** #782 autoreview finding 17: the new auth limiter shared the key with `RATE_LIMITER`; after 25 ordinary requests an IP's next SSO login got 429. Fixed: `RATE_LIMITER_AUTH_KEY_PREFIX` defaults to `rlflx-auth` (red `17d3f65ecf`, fix `5b7cb735a3`, test in `packages/env/src/constants/defaults.test.ts`). Finding 20 (pre-existing: `RATE_LIMITER` vs `RATE_LIMITER_REGISTRATION` collide the same way) is disclosed, not fixed.

**How to apply:** any new limiter gets its own default `*_KEY_PREFIX` plus a defaults test. Pending rulings: 65 (auth default points 25 vs 100 behind NAT, A=100), 66 (callback over budget redirects to `/admin/login?reason=REQUESTS_EXCEEDED`, A recommended).
