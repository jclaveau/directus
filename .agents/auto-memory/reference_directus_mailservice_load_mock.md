---
name: reference_directus_mailservice_load_mock
description: Unit test crashing 'The "paths[0]" argument must be of type string. Received undefined' at mail/index.ts — its import graph reached MailService, which reads EMAIL_TEMPLATES_PATH at load; mock services/mail/index.js
metadata:
  author: Jean Claveau
  type: reference
---

`api/src/services/mail/index.ts` runs `path.resolve(env['EMAIL_TEMPLATES_PATH'])`
at module load. A test whose env leaves it unset crashes before any test runs.

**Why:** moving code into a service that imports `MailService` breaks tests that
never touch mail: #772's move to `UserIdentitiesService` (21bdc63781) crashed
`oauth2.callback.test.ts` and `openid.callback.test.ts`, which mock
`UsersService` but load the real identities service.

**How to apply:** when adding a `MailService` import to a service, grep the tests
that load that service and add
`vi.mock('../../services/mail/index.js', () => ({ MailService: vi.fn() }));`
(a7aba9665d). Related: [[reference_directus_fn_dialect_test_import_cycle]].
