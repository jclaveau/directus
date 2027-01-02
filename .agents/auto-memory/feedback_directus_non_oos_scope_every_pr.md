---
name: feedback_directus_non_oos_scope_every_pr
description: every PR builds only non-oos features; SAML/LDAP/flows/shares/uploads/Redis cluster/non-PG parts go to their gathered issue, never built, asked or reported
metadata:
  type: feedback
---

Every PR, from 2026-12-02 on, sticks to non-oos features (jean, ruling 71: "further
work should stick to the not-oos features in every future pr"). First stated for
#782 alone; widened to every future PR once #782 merged into #772.

Out of scope:
- SAML (#777)
- LDAP (#619)
- flows (#651)
- shares (#657)
- file uploads (#709)
- Redis cluster (#646)
- non-PG dialects (#610)
- SSO with AUTH_*_REQUIRE_VERIFIED_EMAIL off (#798): a consumer MUST turn it on

Their files, and their part of any finding that spans every protocol, go into the
issue that gathers them as a numbered point. Edit that issue's body and put the
`Assisted-by` footer last.

Never build them. Never raise a choice on them. Never report them as a gap in a red
proof.

A ruling that spans every protocol is built for oauth2, openid, password and the
presets only.

**Why:** the 64 A/68 A SAML work had pulled #782 into the oos protocols; jean wants
no PR to drift there again.

**How to apply:** every build or review brief, on any PR, names the oos list above.
Before building a ruling, drop the oos parts and file them in their issue. See
[[feedback_directus_oos_feature_gathered_issue]] and
[[feedback_directus_non_pg_review_points_to_610]].
