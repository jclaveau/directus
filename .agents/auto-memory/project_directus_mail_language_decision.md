---
name: project_directus_mail_language_decision
description: Mail language settled (PR #772, 2026-12-16) — Accept-Language header, then directus_users.language, then en; fork ships en+fr of its 9 templates and subjects; a consumer sets the header from its own saved language
metadata:
  author: Jean Claveau
  type: project
---

Settled by jean 2026-12-16 ("1A 2A 3A"): do NOT re-offer the payload-key or consumer-side `.liquid` options.

- Language order: request `Accept-Language` > `directus_users.language` > `en`. `fr-FR` and `fr` both pick fr; a language with no text (`de-DE`) falls back to en.
- The fork ships `en` + `fr` of the 9 `api/src/services/mail/templates/*.liquid` and every subject literal (`users.ts:981`, `:1081`, `address-proofs.ts:125`). A consumer needs to override none.
- A consumer front sets one `Accept-Language` on its SDK client: the picked language, else the browser's. SSO redirects send no SDK call, so they carry the browser's own header.
- Mails with no triggering request (admin invitation) use the saved language.
- Notification/export/share/comment mails stay English until asked.
- 3 A (2026-12-16): a custom `EMAIL_TEMPLATES_PATH` template with no French copy
  sends the whole mail in en, subject included; a custom `base.liquid` alone still
  lays out French mails.
- 4 A (2026-12-16): a malformed `Accept-Language` q-value (`fr;q=abc`) is skipped,
  the mail still goes, and a warning logs `Accept-Language "fr;q=abc" has a
  malformed q-value`; never a 400.
- `*` counts as no preference; invites' language is oos (#778 point 2).
- 53 A (2026-12-21): a French mail looks for its template in
  `ETP/fr/<t>` → `ETP/<t>` → system `fr/<t>` → system `<t>`; the French layout root is
  `[ETP/fr, ETP, templates/fr, templates]`. `ETP/fr/<t>` existing makes the mail fr.
- 57 A (2026-12-21): a custom template (`ETP/fr/<t>` or `ETP/<t>`) may set
  `{% capture subject %}…{% endcapture %}`; `renderTemplate` renders through a liquidjs
  `Context` and reads `ctx.bottom().subject` (capture and `assign` write there; a
  `{% render %}` partial has its own scope), whitespace collapsed. It replaces the
  mail's subject, a caller's explicit one included, in every language that template
  serves; blank → InvalidPayloadError naming the file, which the callers log (the
  mail is not sent; address proofs answer 503); none → the given subject. A system
  template, or a custom `base.liquid` used as its layout, never sets one.

**Why:** every mail went out in English whatever the browser language.
**How to apply:** a new mail the fork sends needs an `en` and `fr` text and goes through the same language pick.

The admin-link question is settled in [[project_directus_mail_links_front_decision]].
