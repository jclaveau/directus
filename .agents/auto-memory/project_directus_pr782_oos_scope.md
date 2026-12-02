---
name: project_directus_pr782_oos_scope
description: PR #782 builds only non-oos features; SAML/LDAP/flows/shares/uploads/non-PG parts go to their gathered issue
metadata:
  type: project
---

From 2026-12-02 (jean, via the coordinator), all further work on PR #782 sticks to non-oos features.

Out of scope:
- SAML (#777)
- LDAP (#619)
- flows (#651)
- shares (#657)
- file uploads (#709)
- non-PG dialects (#610)

Their files, and their part of any finding that spans every protocol, go into the issue that gathers them as a numbered point. Edit that issue's body and put the `Assisted-by` footer last.

Never build them. Never raise a choice on them. Never report them as a gap in a red proof.

A ruling that spans every protocol is built for oauth2, openid, password and the presets only.

**Why:** jean's standing scope rule for #782. The 64 A/68 A SAML work had pulled the PR into the oos protocols.

**How to apply:** before building any #782 ruling, drop the oos parts and file them in their issue. See [[feedback_directus_oos_feature_gathered_issue]] and [[feedback_directus_non_pg_review_points_to_610]].
