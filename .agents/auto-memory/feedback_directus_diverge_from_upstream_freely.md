---
name: feedback_directus_diverge_from_upstream_freely
description: On this fork, "it would diverge from a pristine upstream file" is NOT a reason to decline a fix — jean does not care about upstream merge friction
metadata:
  author: Jean Claveau
  type: feedback
  repeated_on: [2026-11-30]
---

Stated outright 2026-08-19: _"there is a memory telling you we don't care about
diverging from upstream so plz test the fix then apply your fix"_.

I had declined a nit — declaring `meta` on `Query` in `packages/types` — because that
file and `api/src/utils/sanitize-query.ts` were byte-identical to upstream, citing
AGENTS.md's "keep diffs minimal versus upstream". Wrong call: that line is about not
reformatting untouched lines (which is why the style gate is added-lines-only), not
about refusing a correctness or clarity fix.

**Why:** the fork is a permanent divergence with its own release line; merge friction
on two lines is not a cost worth trading a real fix for.

**How to apply:** weigh a change on its merits. Reserve "leave it" for hunks upstream
already solved equivalently ([[feedback_extract_keep_all_but_upstream_equiv]]).
Still do NOT reformat untouched upstream lines — that rule stands.

**Repeated 2026-11-30 (#772 Rule 29.3):** I recommended A (delete the unreachable base
fallback, keep `getUserID` in 5 drivers "so their upstream shape is kept") over B
(delete it everywhere). jean: B, "there is also a rule to don't care about the radius
of the diff with upstream". Applies to RANKING options too: never list upstream diff
size or merge conflicts as a cost; recommend the option leaving no dead code.

**Repeated 2026-11-30 (#772, provider `default`):** I advised keeping the provider
`default` and `AUTH_DISABLE_DEFAULT` ("upstream's, setups already use it"), recommended
a Rule 4 B that spared other deployments, then "leave the other locales to upstream's
translation sync". jean: "We have only once consumer [...] so we don't care about the
others. Plz align the email provider with the others"; `/auth/login/email` over
`/auth/login` "even if it requires patching the sdk". The fork has ONE consumer:
upstream compatibility of routes, env vars, SDK defaults and translations never ranks
an option. Say what that consumer must change, nothing about other users.
