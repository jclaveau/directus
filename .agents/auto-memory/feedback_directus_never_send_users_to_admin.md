---
name: feedback_directus_never_send_users_to_admin
description: The API never sends anyone to /admin — no mail link, no HTTP redirect, no mail image; it breaks the API / back-office split (Api runs SERVE_APP=false); test pages come from a test or example extension
metadata:
  author: Jean Claveau
  type: feedback
---

Nothing the API produces may point at `/admin/...`: no link in a mail, no
`res.redirect`, no image URL in a mail. Users go to the API or to the
consumer's front; a page needed for tests comes from a test or example
extension, never the admin app.

```
❌ mail link   new Url(env['PUBLIC_URL']).addPath('admin', 'reset-password')
❌ redirect    res.redirect(PUBLIC_URL + '/admin/login?reason=…')   SSO, rate limit
❌ mail image  PUBLIC_URL/admin/img/directus-white.png
❌ a blackbox scenario expecting https://api.example/admin/verify-email
✅ the front's URL (request param under its allow list, or a configured URL)
✅ tests: a page served by an extension under tests/blackbox/extensions/
```

**Why:** jean (2026-12-16, "no redirection to /admin at all"): the
deployments split the API (`SERVE_APP=false`, `/admin` is a 404 there) from the
back office; an end user must never land on the admin. Found when every mail
link and the SSO / rate-limit redirects defaulted to `/admin/...` — upstream's
defaults, plus `fc1c143dab` moving the register verify link from the API GET to
`admin/verify-email`.

**How to apply:** grep `addPath('admin'` and `/admin` in `api/src` on any mail,
auth or redirect change; flag each hit. Related:
[[project_directus_mail_language_decision]].
