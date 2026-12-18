---
name: project-directus-mail-branding-defaults
description: Where a system mail's name/logo/color come from (directus_settings row, not env), why a code fallback never fires, and what the fork defaulted to Scalabus (222 A / 223 B)
metadata:
  author: Jean Claveau
  type: project
---

Mail branding comes from the `directus_settings` row, not env: `project_name`, `project_logo`, `project_color`, `project_url` (`api/src/services/mail/index.ts` `getDefaultTemplateData`). Env only has `EMAIL_FROM` (address; the sender NAME is always `project_name`) and `EMAIL_TEMPLATES_PATH` (same-named `.liquid` file, `base.liquid` included, replaces the built-in).

Fork defaults: `project_name` seed default `'Scalabus'` (`seeds/13-settings.yaml`), code fallback `'Scalabus'`, "Administrator" line dropped from the signature, generator meta says Scalabus. Logo still falls back to `/admin/img/directus-white.png`; a Scalabus white PNG (~80×80, transparent, PNG not SVG: Gmail drops SVG) is pending from jean.

**Why:** 222 A put the fallback in code, but the seed column is NOT NULL with a default, and the settings row is only created on the first settings save, so the fallback never ran on a real DB. Its unit test mocked "no settings row" and proved nothing. A new migration to change the column default was judged useless (jean: drop it) because it only matters to a DB that never saved its settings; existing installs keep a stored "Directus" until renamed in Settings → Project (rewrite option A was NOT picked).

**How to apply:** a branding default must be changed where the value is stored (seed), and checked end to end by the `Blackbox (gmail)` job, which asserts `from: Scalabus` ([[project-directus-bb-gmail-job]]). Never trust a unit test that mocks the row away. Admin-preview mails through the CI gmail account only on dispatch or same-repo PRs (224 A); a PR-triggered preview runs the workflow file from the BASE branch.
