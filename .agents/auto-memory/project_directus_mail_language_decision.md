---
name: project_directus_mail_language_decision
description: Mail language settled (PR #772, 2026-12-16) — Accept-Language header, then directus_users.language, then en; fork ships en+fr of its 9 templates and subjects; Planner sets the header from profileStore.language
metadata:
  author: Jean Claveau
  type: project
---

Settled by jean 2026-12-16 ("1A 2A 3A"): do NOT re-offer the payload-key or Planner-`.liquid` options.

- Language order: request `Accept-Language` > `directus_users.language` > `en`. `fr-FR` and `fr` both pick fr; a language with no text (`de-DE`) falls back to en.
- The fork ships `en` + `fr` of the 9 `api/src/services/mail/templates/*.liquid` and every subject literal (`users.ts:981`, `:1081`, `address-proofs.ts:125`). Planner overrides none.
- Planner (#864): one `Accept-Language` set on the SDK client from `profileStore.language` (`apps/quasar/src/modules/profile/profile.store.ts:124`: picked language, else `getLocale()`). SSO redirects send no SDK call, so they carry the browser's own header.
- Mails with no triggering request (admin invitation) use the saved language.
- Notification/export/share/comment mails stay English until asked.
- 3 A (2026-12-16): a custom `EMAIL_TEMPLATES_PATH` template with no French copy
  sends the whole mail in en, subject included; a custom `base.liquid` alone still
  lays out French mails.
- 4 A (2026-12-16): a malformed `Accept-Language` q-value (`fr;q=abc`) is skipped,
  the mail still goes, and a warning logs `Accept-Language "fr;q=abc" has a
  malformed q-value`; never a 400.
- `*` counts as no preference; invites' language is oos (#778 point 2).

**Why:** every mail went out in English whatever the browser language.
**How to apply:** a new mail the fork sends needs an `en` and `fr` text and goes through the same language pick.

The admin-link question is settled in [[project_directus_mail_links_front_decision]].
