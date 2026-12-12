---
name: feedback_directus_oos_feature_gathered_issue
description: on jclaveau/directus, every point or review finding about a feature the fork does not use for now (flows, comments, Redis cluster, non-PG dialects) goes into ONE "oos feature: X: gathered points" issue per feature, unasked and never addressed in the PR, unless critical or security
metadata:
  author: Jean Claveau
  type: feedback
---

**One gathered issue per out-of-scope feature**, titled `oos feature: <Feature>: gathered points`, body = intro ("<feature> isn't used on this fork for now; add new points here as numbered entries") + numbered sections (failure scenario, code location, proposed fix, tests). Same shape as #610 (non-PG dialects) and #330.

**Review points follow the same route, unasked (jean 2026-11-05, on #679's flow bypass):** "All review points related to an issue marked as oos should go there instead of beeing adressed (unless a critical / security issue)." So no fix, no choice block, no question: file it, link it from the PR's risks, report `filed #N`. Also written into the `pr-autoreview` skill, step 1.

Live ones: #651 (flows: `api/src/flows.ts` FlowManager, flow/operation reloads, `utils/job-queue.ts` as flows uses it), #657 (shares), #627 (runtime extension reloads: marketplace install/uninstall, `enabled` toggle, `ExtensionManager.reload()`; extensions only change by deploy in prod, and jean's view 2026-10-24 is that an env var should forbid these reloads), #622 (SSO: OAuth2/OpenID drivers, the bb mock IdP), #619 (LDAP login: `api/src/auth/drivers/ldap.ts`, `ldapjs`), #709 (file uploads and storage: multipart/JSON/import/tus uploads, replacements, deletes, thumbnails, disk names; opened 2026-11-09, absorbed #635 + #621, see [[project_directus_file_storage_bugs]]), #647 (Comments: `user_updated`/`sender` hand-nulling on user delete → `ON DELETE SET NULL` migration; upstream only lacked it for SQL Server, dropped here), #646 (Redis cluster: SCAN one node, CROSSSLOT, FLUSHDB, readiness, startup message once #644 removes full mode), #610 (non-PG).

**An oos feature never loosens the schema (jean, #772, 2026-11-30):** `directus_sessions.identity` stayed nullable only for share sessions; jean: "identity in sessions must not be nullable", shares being unused. Built NOT NULL, the break filed in #657 (point 3), its blackbox scenarios `@skip`. Don't keep a column nullable or a fallback branch for an oos feature: tighten, file the break.

**Out of scope means untested here, not unwanted (jean, #772, 2026-12-01: "I think
there is a misunderstanding here").** Before parking a point or proposing a design that
leaves a feature opt-in, check whether a consumer is about to need it (the specifics
stay out of this public repo). If so, ask to bring it into scope: its gathered points
become work. Ruled 8 A: oauth2 + openid enter the tested scope in #772 (#622, not
merged at 2026-12-01); saml (#777) and ldap (#619) stay opt-in.

**Why:** jean 2026-10-28: "make ONE issue gathering all the comments feature identified issues as comments are oos for now", then "same reshape needed for the unused oos Redis cluster feature". I had first filed a per-point issue (#647 for the user-delete loop, #646 for cluster) — jean wanted them reshaped, not duplicated.

**How to apply:** a finding on an unused feature → read the feature's gathered issue, PATCH a numbered point in (keep `Assisted-by:` footer last); if none exists yet, open it with that title. REWRITE an existing narrow issue into the gathered one rather than opening a second. Search code AND session history for other points before saying "none". Link from the PR risk line, not a fix in the PR. Edit the issue body, never add a comment. Keep the points out of the review's findings table and the end-of-task report: at most one line there, e.g. "2 ldap points filed in #619". See [[feedback_directus_non_pg_review_points_to_610]].

**Opt-in code in the diff is still oos (jean, #782, 2026-12-02):** the saml and ldap protocol bundles (`packages/core-extensions/auth-protocol-saml`, `-ldap`) sit in #782's diff because cross-protocol rulings (63 B logs, auth/registration limiters) touched them. Reviewers took them as normal code and I relayed SAML points as choices (64 A, 66/68's ACS part, "SAML ACS never seen red" gaps). jean: "I previously told you to mark SAML OOS and disable it so why does it keep appearing in the review loop?", then "tell the agent to stick to non-oos features". **How to apply:** every review/build brief names the oos features explicitly (saml → #777, ldap → #619, plus the list above) and says: their files and their part of a cross-protocol finding are filed to the issue, never a choice, never built, never a red-proof gap in the report. A cross-protocol ruling is built for the in-scope protocols only.
