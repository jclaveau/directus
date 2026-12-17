---
name: project_directus_review_api_mx_check_vs_e2e
description: A local review API keeps the mail-domain (MX) check on, so consumer e2e specs registering example.com / test.com addresses fail locally though CI passes; rerun with AUTH_EMAIL_CHECK_DOMAIN=false for one process
metadata:
  author: Jean Claveau
  type: project
---

A local review API answers 400 `"example.com" receives no mail` on register; CI sets `AUTH_EMAIL_CHECK_DOMAIN=false`. Consumer e2e specs that register through the sign-up form (sso-register, onboarding fixtures) therefore fail locally, not from the change under test.

**Why:** cost 3 diagnosis rounds. A probe with a real domain (gmail.com) returned 204 and created an account; mail went to the local catcher, but delete such probe users.

**How to apply:**
- Before blaming a change, rerun the failing spec with the change reverted; same failure = environment.
- To run such a spec locally: restart the API with `AUTH_EMAIL_CHECK_DOMAIN=false` for that process only, rerun, restart normally, confirm a `@test.com` register is refused again. Never edit the review `.env`.
- A spec whose header says "a local rerun needs a fresh test user": delete the user and its saved login folder, then rerun with the check off (the fixture re-registers).
