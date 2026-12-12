---
name: feedback_directus_identity_prefers_strict_single_rule
description: On #772 identity choices jean picks the one strict rule over a convenience exception or an admin override — recommend that way first
metadata:
  author: Jean Claveau
  type: feedback
---

On identity choices, recommend ONE rule, same on sign-up, login and link, with
no setting that can stand in for the provider's proof.

**Why:** jean 2026-12-10 turned down exceptions recommended to them: an admin
domain list vouching an address (177 A overturned by 177.2 A, "proven and true
in any case, not configurable"), letting a known identity log in with an
unvouched address (181), an extra login step that stops nothing a password reset
does not already open (173.2.1).

**How to apply:** before recommending an option with an exception or a flag, say
what it protects against; if the answer is "a rare lockout" or "an edge org
setup", recommend the strict option. An
opt-out is fine when strict is the default and it never stores an unproven
address: 183 (2026-12-11) kept `AUTH_<P>_REQUIRE_VERIFIED_EMAIL`, true by
default, over removing every flag.

Same taste for typos and old links (2026-12-11): a generic mechanism over a
curated list or stored tokens (a "retype email" field over a typo-domain list;
one `address_remove` row over remembering used links). See
[[project_directus_multi_identity_rulings]].
