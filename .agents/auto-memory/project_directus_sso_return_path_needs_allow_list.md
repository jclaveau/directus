---
name: project_directus_sso_return_path_needs_allow_list
description: A new front path for an SSO provider's return (e.g. /login/sso-return) needs adding to AUTH_<PROVIDER>_REDIRECT_ALLOW_LIST on every deployed env — so reuse an allowed path (/login) and fix the guard instead
metadata:
  author: Jean Claveau
  type: project
---

Directus accepts an SSO return only when its path exactly matches an `isUrlAllowed` entry of the provider's `AUTH_<PROVIDER>_REDIRECT_ALLOW_LIST`. A consumer usually lists its `/login` only.

**Why:** a new `/login/sso-return` route in a consumer front looked free but needs that path in the allow list on every env. Deployed env vars are never changed without jean's explicit ask ([[feedback_no_railway_env_var_changes_without_explicit_ask]]). The recommendation flipped to the front's guard letting `/login?sso=` through, and jean followed it.

**How to apply:** before recommending a new return/redirect path for an auth flow, grep the `*_REDIRECT_ALLOW_LIST` envs. If the path is new, cost it as an env change and prefer an option that reuses `/login`.
