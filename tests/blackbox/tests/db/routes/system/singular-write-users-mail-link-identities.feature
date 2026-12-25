Feature: A mailed link proves its address by a mail-link identity

  - An address is verified while an identity points at it: the SSO identity
    its provider proved it by, or the `mail-link` identity a mailed link
    writes. Its `value` is the id of the address row, so that no search of the
    identities finds an address (244 C). It holds who verified it and when.
  - An import states an address verified elsewhere by the same identity: an
    admin creates it, naming the address row in `email` (246 A).
  - An exported account is imported, then imported again, with the same rows as
    result: an unstored id is created with it, a row stored as sent is left
    unwritten. An export masks a secret, and a mask is refused (247 C).
  - A `mail-link` identity logs in to nothing. Its owner removes it as any
    other identity: the address stays, unverified (45 A).
  - A removed address takes every identity pointing at it: a login it proved
    opens the account no more (301 A). A payload that keeps one of them while
    it removes the address is refused, and writes nothing (304 A).
  - `/auth-events` keeps who added an address to an account, and from which ip,
    after the address is gone (302 B).
  - Removing the last login that proves the contact address flags the oldest
    other proved address contact, if any, and a notification tells the
    account: in its saved `language`, else its request's, else en, naming
    who removed it, the account or an administrator (238.1 A).
  - `!jwt` signs its claims with the instance's secret, as Directus signs the
    token it mails. A password row holds the argon2 hash of `first-password`,
    whose `hash` is `570182ad`.
  - Public registration is a setting every user shares: the feature puts the
    registration settings back as it found them once its scenarios ran.
  - A request authenticates as the admin, or with the token its `as` cell
    holds. `<run>` stands for a value unique to the scenario. A response cell
    states the keys it checks.

  Scenario: an added address's link writes one mail-link identity (180.1 A)
    Given the rows of directus_users:
      | id    | password                                                              |
      | <own> | $argon2id$v=19$m=1024,p=1,t=1$BcPsdrIsNpFpkpLtDh95FA$PyzvmEPs65/hmc0s |
    And the rows of directus_user_emails:
      | id            | user  | address               | contact |
      | <own-address> | <own> | own-<run>@example.com | true    |
    Then these requests get these responses:
      | request                              | response                            |
      | method: POST                         | code: 204                           |+
      | path: /users/emails/verify           |                                     |
      | payload:                             |                                     |
      |   token: !jwt                        |                                     |
      |     user: <own>                      |                                     |
      |     address: Added-<run>@Example.com |                                     |
      |     flow: add                        |                                     |
      |     scope: email-verification        |                                     |
      |     iat: 4102444800                  |                                     |
      |   password: first-password           |                                     |
      | method: POST                         | code: 204                           |+
      | path: /users/emails/verify           |                                     |
      | payload:                             |                                     |
      |   token: !jwt                        |                                     |
      |     user: <own>                      |                                     |
      |     address: Added-<run>@Example.com |                                     |
      |     flow: add                        |                                     |
      |     scope: email-verification        |                                     |
      |     iat: 4102444800                  |                                     |
      |   password: first-password           |                                     |
      | method: GET                          | code: 200                           |+
      | path: /users/<own>                   | body:                               |
      | query:                               |   data:                             |
      |   fields:                            |     identities:                     |
      |     - identities.kind                |       - kind: mail-link             |
      |     - identities.email.address       |         email:                      |
      |     - identities.user_verified       |           address: >-               |
      |                                      |             Added-<run>@Example.com |
      |                                      |         user_verified: null         |

  Scenario: a sign-up link writes a mail-link identity
    Given these requests are sent:
      | request                                  | response  |
      | method: PATCH                            | code: 200 |+
      | path: /settings                          |           |
      | payload:                                 |           |
      |   public_registration: true              |           |
      |   public_registration_verify_email: true |           |
      |   public_registration_role: null         |           |
      |   public_registration_email_filter: null |           |
    Then these requests get these responses:
      | request                               | response                             |
      | method: POST                          | code: 204                            |+
      | path: /users/register/email           |                                      |
      | headers:                              |                                      |
      |   X-Forwarded-For: 198.51.100.61      |                                      |
      | payload:                              |                                      |
      |   email: signed-<run>@example.com     |                                      |
      |   password: registered-password       |                                      |
      | method: GET                           | code: 200                            |+
      | path: /users                          | body:                                |
      | query:                                |   data:                              |
      |   fields: id,identities.kind          |     - identities: []                 |
      |   filter[emails][address][_eq]: >-    |                                      |
      |     signed-<run>@example.com          |                                      |
      | remember: registered-user             |                                      |
      | method: POST                          | code: 204                            |+
      | path: /users/emails/verify            |                                      |
      | payload:                              |                                      |
      |   token: !jwt                         |                                      |
      |     user: <registered-user>           |                                      |
      |     address: signed-<run>@example.com |                                      |
      |     flow: sign-up                     |                                      |
      |     scope: email-verification         |                                      |
      |   password: registered-password       |                                      |
      | method: GET                           | code: 200                            |+
      | path: /users/<registered-user>        | body:                                |
      | query:                                |   data:                              |
      |   fields:                             |     status: active                   |
      |     - status                          |     identities:                      |
      |     - identities.kind                 |       - kind: mail-link              |
      |     - identities.email.address        |         email:                       |
      |                                       |           address: >-                |
      |                                       |             signed-<run>@example.com |

  Scenario: an accepted invite writes a mail-link identity
    Given the rows of directus_roles:
      | id             | name          |
      | <invitee-role> | invitee-<run> |
    And the rows of directus_users:
      | id          | role           | status  |
      | <accepting> | <invitee-role> | invited |
    And the rows of directus_user_emails:
      | id        | user        | address                     |
      | <address> | <accepting> | accepting-<run>@example.com |
    Then these requests get these responses:
      | request                                | response                 |
      | method: POST                           | code: 204                |+
      | path: /users/invite/accept             |                          |
      | payload:                               |                          |
      |   token: !jwt                          |                          |
      |     email: accepting-<run>@example.com |                          |
      |     scope: invite                      |                          |
      |   password: accepted-password          |                          |
      | method: GET                            | code: 200                |+
      | path: /users/<accepting>               | body:                    |
      | query:                                 |   data:                  |
      |   fields:                              |     identities:          |
      |     - identities.kind                  |       - kind: mail-link  |
      |     - identities.email                 |         email: <address> |

  Scenario: a password reset writes a mail-link identity
    Given the rows of directus_users:
      | id     | password                                                              |
      | <user> | $argon2id$v=19$m=1024,p=1,t=1$BcPsdrIsNpFpkpLtDh95FA$PyzvmEPs65/hmc0s |
    And the rows of directus_user_emails:
      | id           | user   | address                 | contact |
      | <user-email> | <user> | reset-<run>@example.com | true    |
    Then these requests get these responses:
      | request                            | response                    |
      | method: POST                       | code: 204                   |+
      | path: /auth/password/reset         |                             |
      | payload:                           |                             |
      |   token: !jwt                      |                             |
      |     email: reset-<run>@example.com |                             |
      |     scope: password-reset          |                             |
      |     hash: 570182ad                 |                             |
      |   password: reset-password         |                             |
      | method: GET                        | code: 200                   |+
      | path: /users/<user>                | body:                       |
      | query:                             |   data:                     |
      |   fields:                          |     identities:             |
      |     - identities.kind              |       - kind: mail-link     |
      |     - identities.email             |         email: <user-email> |
      |     - identities.value             |         value: <user-email> |

  Scenario: an account registered from a reset mail holds a mail-link identity
    Given these requests are sent:
      | request                                  | response  |
      | method: PATCH                            | code: 200 |+
      | path: /settings                          |           |
      | payload:                                 |           |
      |   public_registration: true              |           |
      |   public_registration_email_filter: null |           |
    Then these requests get these responses:
      | request                              | response                             |
      | method: POST                         | code: 200                            |+
      | path: /users/register/proven-address |                                      |
      | payload:                             |                                      |
      |   proof: !jwt                        |                                      |
      |     address: free-<run>@example.com  |                                      |
      |     providers: [email]               |                                      |
      |     canRegister: true                |                                      |
      |     scope: address-proof             |                                      |
      |   password: owner-password           |                                      |
      | method: GET                          | code: 200                            |+
      | path: /users                         | body:                                |
      | query:                               |   data:                              |
      |   fields:                            |     - identities:                    |
      |     - identities.kind                |         - kind: mail-link            |
      |     - identities.email.address       |           email:                     |
      |   filter[emails][address][_eq]: >-   |             address: >-              |
      |     free-<run>@example.com           |               free-<run>@example.com |

  Scenario: an admin's mail-link identity proves its address (246 A)
    Given the rows of directus_users:
      | id     |
      | <user> |
    And the rows of directus_user_emails:
      | id      | user   | address                 | contact |
      | <stamp> | <user> | stamp-<run>@example.com | true    |
      | <dated> | <user> | dated-<run>@example.com | false   |
    Then these requests get these responses:
      | request                            | response                            |
      | method: PATCH                      | code: 200                           |+
      | path: /users/<user>                |                                     |
      | payload:                           |                                     |
      |   identities:                      |                                     |
      |     create:                        |                                     |
      |       - kind: mail-link            |                                     |
      |         email: <stamp>             |                                     |
      |       - kind: mail-link            |                                     |
      |         email: <dated>             |                                     |
      |         date_created: >-           |                                     |
      |           2026-01-01T00:00:00.000Z |                                     |
      | method: GET                        | code: 200                           |+
      | path: /users/<user>                | body:                               |
      | query:                             |   data:                             |
      |   fields:                          |     identities:                     |
      |     - identities.email.address     |       - email:                      |
      |     - identities.kind              |           address: >-               |
      |     - identities.value             |             dated-<run>@example.com |
      |   deep:                            |         kind: mail-link             |
      |     identities:                    |         value: <dated>              |
      |       _sort: email.address         |       - email:                      |
      |       _filter:                     |           address: >-               |
      |         user_verified:             |             stamp-<run>@example.com |
      |           _eq: $CURRENT_USER       |         kind: mail-link             |
      |                                    |         value: <stamp>              |
      | method: GET                        | code: 200                           |+
      | path: /users/<user>                | body:                               |
      | query:                             |   data:                             |
      |   fields:                          |     identities:                     |
      |     - identities.value             |       - value: <dated>              |
      |   deep:                            |                                     |
      |     identities:                    |                                     |
      |       _filter:                     |                                     |
      |         date_created:              |                                     |
      |           _lt: 2026-01-02          |                                     |

  Scenario: an admin proves every address of an account, the contact not the oldest
    Given the rows of directus_users:
      | id     |
      | <user> |
    And the rows of directus_user_emails:
      | id       | user   | address                  | contact | date_created |
      | <old>    | <user> | old-<run>@example.com    | false   | 2026-01-01   |
      | <picked> | <user> | picked-<run>@example.com | true    | 2026-01-02   |
    Then these requests get these responses:
      | request                            | response                             |
      | method: POST                       | code: 200                            |+
      | path: /users                       | body:                                |
      | query:                             |   data:                              |
      |   fields:                          |     emails:                          |
      |     - emails.address               |       - address: a-<run>@example.com |
      |     - emails.contact               |         contact: false               |
      |   deep:                            |       - address: b-<run>@example.com |
      |     emails:                        |         contact: true                |
      |       _sort: address               |                                      |
      | payload:                           |                                      |
      |   emails:                          |                                      |
      |     - address: a-<run>@example.com |                                      |
      |     - address: b-<run>@example.com |                                      |
      |       contact: true                |                                      |
      | method: PATCH                      | code: 200                            |+
      | path: /users/<user>                |                                      |
      | payload:                           |                                      |
      |   identities:                      |                                      |
      |     create:                        |                                      |
      |       - kind: mail-link            |                                      |
      |         email: <old>               |                                      |
      |       - kind: mail-link            |                                      |
      |         email: <picked>            |                                      |
      | method: GET                        | code: 200                            |+
      | path: /users/<user>                | body:                                |
      | query:                             |   data:                              |
      |   fields:                          |     emails:                          |
      |     - emails.contact               |       - contact: false               |
      |     - emails.identities.value      |         identities:                  |
      |   deep:                            |           - value: <old>             |
      |     emails:                        |       - contact: true                |
      |       _sort: address               |         identities:                  |
      |                                    |           - value: <picked>          |

  Scenario: an identity verifies an address, no key of the address does (246 A)
    Given the rows of directus_users:
      | id      |
      | <own>   |
      | <other> |
    And the rows of directus_user_emails:
      | id              | user    | address                 | contact |
      | <own-address>   | <own>   | own-<run>@example.com   | true    |
      | <other-address> | <other> | other-<run>@example.com | true    |
    Then these requests get these responses:
      | request                              | response                             |
      | method: PATCH                        | code: 400                            |+
      | path: /users/<own>                   | body:                                |
      | payload:                             |   errors:                            |
      |   emails:                            |     - message: >-                    |
      |     create:                          |         Invalid payload. An identity |
      |       - address: b-<run>@example.com |         verifies an address: send    |
      |         verified: true               |         its "mail-link" identity     |
      |                                      |         instead.                     |
      | method: PATCH                        | code: 400                            |+
      | path: /users/<own>                   | body:                                |
      | payload:                             |   errors:                            |
      |   identities:                        |     - message: >-                    |
      |     create:                          |         Invalid payload. A mail-link |
      |       - kind: mail-link              |         identity needs the "email"   |
      |         value: own-<run>@example.com |         it proves.                   |
      | method: PATCH                        | code: 400                            |+
      | path: /users/<own>                   | body:                                |
      | payload:                             |   errors:                            |
      |   identities:                        |     - message: >-                    |
      |     create:                          |         Invalid payload. The address |
      |       - kind: mail-link              |         "<other-address>"            |
      |         email: <other-address>       |         isn't one of the account's.  |
      | method: PATCH                        | code: 400                            |+
      | path: /users/<own>                   | body:                                |
      | payload:                             |   errors:                            |
      |   identities:                        |     - message: >-                    |
      |     create:                          |         Invalid payload. The "value" |
      |       - kind: mail-link              |         of a mail-link identity is   |
      |         email: <own-address>         |         the id of its address, not   |
      |         value: own-<run>@example.com |         "own-<run>@example.com".     |
      | method: GET                          | code: 200                            |+
      | path: /users/<own>                   | body:                                |
      | query:                               |   data:                              |
      |   fields:                            |     emails:                          |
      |     - emails.id                      |       - id: <own-address>            |
      |     - identities.id                  |     identities: []                   |

  Scenario: an exported account imported twice keeps the same rows (247 C)
    Then these requests get these responses:
      | request                            | response                                 |
      | method: POST                       | code: 200                                |+
      | path: /utils/import/directus_users |                                          |
      | file:                              |                                          |
      |   name: users.json                 |                                          |
      |   content: >-                      |                                          |
      |     [{                             |                                          |
      |     "id": "<ada>",                 |                                          |
      |     "first_name": "Ada",           |                                          |
      |     "password": null,              |                                          |
      |     "token": null,                 |                                          |
      |     "tfa_secret": null,            |                                          |
      |     "contact_email":               |                                          |
      |     "ada-<run>@example.com",       |                                          |
      |     "emails": [{                   |                                          |
      |     "id": "<work>",                |                                          |
      |     "address":                     |                                          |
      |     "ada-<run>@example.com",       |                                          |
      |     "contact": true,               |                                          |
      |     "date_created":                |                                          |
      |     "2024-03-01T10:00:00.000Z",    |                                          |
      |     "identities": [{               |                                          |
      |     "id": "<proof>",               |                                          |
      |     "kind": "mail-link",           |                                          |
      |     "value": "<work>",             |                                          |
      |     "user_verified": null,         |                                          |
      |     "date_created":                |                                          |
      |     "2024-03-02T10:00:00.000Z"     |                                          |
      |     }, {                           |                                          |
      |     "id": "<google>",              |                                          |
      |     "kind": "google",              |                                          |
      |     "value": "g-<run>",            |                                          |
      |     "user_verified": null,         |                                          |
      |     "user_info": {"name": "Ada"},  |                                          |
      |     "scope": "openid",             |                                          |
      |     "date_created":                |                                          |
      |     "2024-03-03T10:00:00.000Z"     |                                          |
      |     }]                             |                                          |
      |     }],                            |                                          |
      |     "identities":                  |                                          |
      |     ["<proof>", "<google>"]        |                                          |
      |     }]                             |                                          |
      | method: GET                        | code: 200                                |+
      | path: /users                       | body:                                    |
      | query:                             |   - first_name: Ada                      |
      |   export: json                     |     password: null                       |
      |   filter:                          |     token: null                          |
      |     id:                            |     tfa_secret: null                     |
      |       _eq: <ada>                   |     contact_email: ada-<run>@example.com |
      |   fields:                          |     emails:                              |
      |     - first_name                   |       - id: <work>                       |
      |     - password                     |         address: ada-<run>@example.com   |
      |     - token                        |         contact: true                    |
      |     - tfa_secret                   |         date_created:                    |
      |     - contact_email                |           "2024-03-01T10:00:00.000Z"     |
      |     - emails.*                     |         identities:                      |
      |     - emails.identities.*          |           - id: <proof>                  |
      |     - identities                   |             kind: mail-link              |
      |   deep:                            |             value: <work>                |
      |     identities:                    |             user_verified: null          |
      |       _sort: date_created          |             date_created:                |
      |     emails:                        |               "2024-03-02T10:00:00.000Z" |
      |       identities:                  |           - id: <google>                 |
      |         _sort: date_created        |             kind: google                 |
      |                                    |             value: g-<run>               |
      |                                    |             user_verified: null          |
      |                                    |             user_info:                   |
      |                                    |               name: Ada                  |
      |                                    |             scope: openid                |
      |                                    |             date_created:                |
      |                                    |               "2024-03-03T10:00:00.000Z" |
      |                                    |     identities:                          |
      |                                    |       - <proof>                          |
      |                                    |       - <google>                         |
      | method: POST                       | code: 200                                |+
      | path: /utils/import/directus_users |                                          |
      | file:                              |                                          |
      |   name: users.json                 |                                          |
      |   content: >-                      |                                          |
      |     [{                             |                                          |
      |     "id": "<ada>",                 |                                          |
      |     "first_name": "Ada",           |                                          |
      |     "password": null,              |                                          |
      |     "token": null,                 |                                          |
      |     "tfa_secret": null,            |                                          |
      |     "contact_email":               |                                          |
      |     "ada-<run>@example.com",       |                                          |
      |     "emails": [{                   |                                          |
      |     "id": "<work>",                |                                          |
      |     "address":                     |                                          |
      |     "ada-<run>@example.com",       |                                          |
      |     "contact": true,               |                                          |
      |     "date_created":                |                                          |
      |     "2024-03-01T10:00:00.000Z",    |                                          |
      |     "identities": [{               |                                          |
      |     "id": "<proof>",               |                                          |
      |     "kind": "mail-link",           |                                          |
      |     "value": "<work>",             |                                          |
      |     "user_verified": null,         |                                          |
      |     "date_created":                |                                          |
      |     "2024-03-02T10:00:00.000Z"     |                                          |
      |     }, {                           |                                          |
      |     "id": "<google>",              |                                          |
      |     "kind": "google",              |                                          |
      |     "value": "g-<run>",            |                                          |
      |     "user_verified": null,         |                                          |
      |     "user_info": {"name": "Ada"},  |                                          |
      |     "scope": "openid",             |                                          |
      |     "date_created":                |                                          |
      |     "2024-03-03T10:00:00.000Z"     |                                          |
      |     }]                             |                                          |
      |     }],                            |                                          |
      |     "identities":                  |                                          |
      |     ["<proof>", "<google>"]        |                                          |
      |     }]                             |                                          |
      | method: GET                        | code: 200                                |+
      | path: /users                       | body:                                    |
      | query:                             |   - first_name: Ada                      |
      |   export: json                     |     password: null                       |
      |   filter:                          |     token: null                          |
      |     id:                            |     tfa_secret: null                     |
      |       _eq: <ada>                   |     contact_email: ada-<run>@example.com |
      |   fields:                          |     emails:                              |
      |     - first_name                   |       - id: <work>                       |
      |     - password                     |         address: ada-<run>@example.com   |
      |     - token                        |         contact: true                    |
      |     - tfa_secret                   |         date_created:                    |
      |     - contact_email                |           "2024-03-01T10:00:00.000Z"     |
      |     - emails.*                     |         identities:                      |
      |     - emails.identities.*          |           - id: <proof>                  |
      |     - identities                   |             kind: mail-link              |
      |   deep:                            |             value: <work>                |
      |     identities:                    |             user_verified: null          |
      |       _sort: date_created          |             date_created:                |
      |     emails:                        |               "2024-03-02T10:00:00.000Z" |
      |       identities:                  |           - id: <google>                 |
      |         _sort: date_created        |             kind: google                 |
      |                                    |             value: g-<run>               |
      |                                    |             user_verified: null          |
      |                                    |             user_info:                   |
      |                                    |               name: Ada                  |
      |                                    |             scope: openid                |
      |                                    |             date_created:                |
      |                                    |               "2024-03-03T10:00:00.000Z" |
      |                                    |     identities:                          |
      |                                    |       - <proof>                          |
      |                                    |       - <google>                         |
      | method: GET                        | code: 200                                |+
      | path: /revisions                   | body:                                    |
      | query:                             |   data:                                  |
      |   filter:                          |     - activity:                          |
      |     item:                          |         action: create                   |
      |       _in:                         |     - activity:                          |
      |         - <work>                   |         action: create                   |
      |         - <proof>                  |     - activity:                          |
      |         - <google>                 |         action: create                   |
      |   fields:                          |                                          |
      |     - activity.action              |                                          |

  Scenario: rows keep their ids, sent again they change nothing (247 C)
    Then these requests get these responses:
      | request                                    | response                 |
      | method: POST                               | code: 200                |+
      | path: /users                               | body:                    |
      | query:                                     |   data:                  |
      |   fields: emails.identities.id             |     emails:              |
      |   deep:                                    |       - identities:      |
      |     emails:                                |           - id: <proof>  |
      |       identities:                          |           - id: <google> |
      |         _sort: -kind                       |                          |
      | payload:                                   |                          |
      |   id: <ada>                                |                          |
      |   emails:                                  |                          |
      |     - id: <work>                           |                          |
      |       address: ada-<run>@example.com       |                          |
      |       contact: true                        |                          |
      |       date_created: "2024-03-01T10:00:00Z" |                          |
      |       identities:                          |                          |
      |         - id: <proof>                      |                          |
      |           kind: mail-link                  |                          |
      |           value: <work>                    |                          |
      |         - id: <google>                     |                          |
      |           kind: google                     |                          |
      |           value: g-<run>                   |                          |
      | method: PATCH                              | code: 200                |+
      | path: /users/<ada>                         | body:                    |
      | query:                                     |   data:                  |
      |   fields: emails.identities.id             |     emails:              |
      |   deep:                                    |       - identities:      |
      |     emails:                                |           - id: <proof>  |
      |       identities:                          |           - id: <google> |
      |         _sort: -kind                       |                          |
      | payload:                                   |                          |
      |   emails:                                  |                          |
      |     - id: <work>                           |                          |
      |       address: ada-<run>@example.com       |                          |
      |       contact: true                        |                          |
      |       date_created: "2024-03-01T10:00:00Z" |                          |
      |       identities:                          |                          |
      |         - id: <proof>                      |                          |
      |           kind: mail-link                  |                          |
      |           value: <work>                    |                          |
      |         - id: <google>                     |                          |
      |           kind: google                     |                          |
      |           value: g-<run>                   |                          |
      | method: PATCH                              | code: 200                |+
      | path: /users/<ada>                         | body:                    |
      | query:                                     |   data:                  |
      |   fields: emails.identities.id             |     emails:              |
      |   deep:                                    |       - identities:      |
      |     emails:                                |           - id: <proof>  |
      |       identities:                          |           - id: <google> |
      |         _sort: -kind                       |                          |
      | payload:                                   |                          |
      |   emails:                                  |                          |
      |     - <work>                               |                          |
      |   identities:                              |                          |
      |     - <proof>                              |                          |
      |     - <google>                             |                          |

  Scenario: an import changes no stored row, takes no account's and no mask (247 C)
    Given the rows of directus_users:
      | id      |
      | <own>   |
      | <other> |
    And the rows of directus_user_emails:
      | id              | user    | address                 | contact |
      | <own-address>   | <own>   | own-<run>@example.com   | true    |
      | <other-address> | <other> | other-<run>@example.com | true    |
    And the rows of directus_user_identities:
      | id             | user    | kind   | value         | email           |
      | <own-google>   | <own>   | google | g-own-<run>   | <own-address>   |
      | <other-google> | <other> | google | g-other-<run> | <other-address> |
    Then these requests get these responses:
      | request                              | response                                |
      | method: PATCH                        | code: 400                               |+
      | path: /users/<own>                   | body:                                   |
      | payload:                             |   errors:                               |
      |   emails:                            |     - message: >-                       |
      |     - id: <own-address>              |         Invalid payload. You can't      |
      |       address: new-<run>@example.com |         change the "address" value      |
      |                                      |         manually.                       |
      | method: PATCH                        | code: 400                               |+
      | path: /users/<own>                   | body:                                   |
      | payload:                             |   errors:                               |
      |   identities:                        |     - message: >-                       |
      |     create:                          |         Invalid payload. You can't      |
      |       - id: <own-google>             |         change the "value" value        |
      |         kind: google                 |         manually.                       |
      |         value: other-<run>           |                                         |
      | method: PATCH                        | code: 403                               |+
      | path: /users/<own>                   | body:                                   |
      | payload:                             |   errors:                               |
      |   identities:                        |     - message: >-                       |
      |     create:                          |         The identity "<other-google>"   |
      |       - id: <other-google>           |         isn't one of the account's      |
      |         kind: google                 |                                         |
      |         value: g-other-<run>         |                                         |
      | method: POST                         | code: 403                               |+
      | path: /users                         | body:                                   |
      | payload:                             |   errors:                               |
      |   emails:                            |     - message: >-                       |
      |     - id: <own-address>              |         The address "<own-address>"     |
      |       address: own-<run>@example.com |         isn't one of the account's      |
      | method: PATCH                        | code: 400                               |+
      | path: /users/<own>                   | body:                                   |
      | payload:                             |   errors:                               |
      |   password: "**********"             |     - message: >-                       |
      |                                      |         Invalid payload.                |
      |                                      |         "password" holds the mask of a  |
      |                                      |         secret, not its value:          |
      |                                      |         leave it out.                   |
      | method: PATCH                        | code: 400                               |+
      | path: /users/<own>                   | body:                                   |
      | payload:                             |   errors:                               |
      |   token: "**********"                |     - message: >-                       |
      |                                      |         Invalid payload.                |
      |                                      |         "token" holds the mask of a     |
      |                                      |         secret, not its value:          |
      |                                      |         leave it out.                   |
      | method: PATCH                        | code: 400                               |+
      | path: /users/<own>                   | body:                                   |
      | payload:                             |   errors:                               |
      |   identities:                        |     - message: >-                       |
      |     update:                          |         Invalid payload.                |
      |       - id: <own-google>             |         "auth_data" holds the mask of a |
      |         auth_data: "**********"      |         secret, not its value:          |
      |                                      |         leave it out.                   |
      | method: GET                          | code: 200                               |+
      | path: /users/<own>                   | body:                                   |
      | query:                               |   data:                                 |
      |   fields:                            |     password: null                      |
      |     - password                       |     token: null                         |
      |     - token                          |     emails:                             |
      |     - emails.address                 |       - address: own-<run>@example.com  |
      |     - identities.value               |     identities:                         |
      |                                      |       - value: g-own-<run>              |

  Scenario: a user removes the proof of an address, or the address with it (45 A)
    Given the rows of directus_users:
      | id    | password                                                              |
      | <own> | $argon2id$v=19$m=1024,p=1,t=1$BcPsdrIsNpFpkpLtDh95FA$PyzvmEPs65/hmc0s |
    And the rows of directus_user_emails:
      | id            | user  | address                 | contact |
      | <own-address> | <own> | own-<run>@example.com   | true    |
      | <old-address> | <own> | other-<run>@example.com | false   |
    And the rows of directus_user_identities:
      | id          | user  | kind      | value         | email         |
      | <own-proof> | <own> | mail-link | <own-address> | <own-address> |
      | <old-proof> | <own> | mail-link | <old-address> | <old-address> |
    Then these requests get these responses:
      | request                                | response                       |
      | method: POST                           | code: 200                      |+
      | path: /auth/login/email                |                                |
      | payload:                               |                                |
      |   email: own-<run>@example.com         |                                |
      |   password: first-password             |                                |
      |   mode: session                        |                                |
      | remember_session: own-session          |                                |
      | as: <own-session>                      | code: 204                      |+
      | method: POST                           |                                |
      | path: /auth/reauthenticate             |                                |
      | payload:                               |                                |
      |   password: first-password             |                                |
      | as: <own-session>                      | code: 204                      |+
      | method: DELETE                         |                                |
      | path: /users/me/identities/<old-proof> |                                |
      | method: GET                            | code: 200                      |+
      | path: /users/<own>                     | body:                          |
      | query:                                 |   data:                        |
      |   fields:                              |     emails:                    |
      |     - emails.id                        |       - id: <own-address>      |
      |     - emails.contact                   |         contact: true          |
      |     - identities.id                    |       - id: <old-address>      |
      |   deep:                                |         contact: false         |
      |     emails:                            |     identities:                |
      |       _sort: -contact                  |       - id: <own-proof>        |
      | as: <own-session>                      | code: 204                      |+
      | method: DELETE                         |                                |
      | path: /users/me/emails/<old-address>   |                                |
      | method: GET                            | code: 200                      |+
      | path: /users/<own>                     | body:                          |
      | query:                                 |   data:                        |
      |   fields:                              |     emails:                    |
      |     - emails.id                        |       - id: <own-address>      |
      |     - identities.id                    |     identities:                |
      |                                        |       - id: <own-proof>        |

  Scenario: a removed address takes the login proving it (301 A)
    Given the rows of directus_users:
      | id    | password                                                              |
      | <own> | $argon2id$v=19$m=1024,p=1,t=1$BcPsdrIsNpFpkpLtDh95FA$PyzvmEPs65/hmc0s |
    And the rows of directus_user_emails:
      | id      | user  | address                | contact |
      | <work>  | <own> | work-<run>@example.com | true    |
      | <gmail> | <own> | own-<run>@gmail.com    | false   |
    And the rows of directus_user_identities:
      | id           | user  | kind      | value   | email   |
      | <work-proof> | <own> | mail-link | <work>  | <work>  |
      | <google>     | <own> | google    | g-<run> | <gmail> |
    And the rows of directus_sessions:
      | token        | user  | identity | expires              |
      | google-<run> | <own> | <google> | 2100-01-01T00:00:00Z |
    Then these requests get these responses:
      | request                         | response                          |
      | method: POST                    | code: 200                         |+
      | path: /auth/login/email         |                                   |
      | payload:                        |                                   |
      |   email: work-<run>@example.com |                                   |
      |   password: first-password      |                                   |
      |   mode: session                 |                                   |
      | remember_session: own-session   |                                   |
      | as: <own-session>               | code: 204                         |+
      | method: POST                    |                                   |
      | path: /auth/reauthenticate      |                                   |
      | payload:                        |                                   |
      |   password: first-password      |                                   |
      | as: <own-session>               | code: 204                         |+
      | method: DELETE                  |                                   |
      | path: /users/me/emails/<gmail>  |                                   |
      | method: GET                     | code: 200                         |+
      | path: /users/<own>              | body:                             |
      | query:                          |   data:                           |
      |   fields:                       |     identities:                   |
      |     - identities.kind           |       - kind: mail-link           |
      |     - identities.email          |         email: <work>             |
      | method: POST                    | code: 401                         |+
      | path: /auth/refresh             | body:                             |
      | payload:                        |   errors:                         |
      |   refresh_token: google-<run>   |     - message: >-                 |
      |   mode: json                    |         Invalid user credentials. |

  Scenario: an admin keeps no identity of an address it removes (304 A)
    Given the rows of directus_users:
      | id    |
      | <own> |
    And the rows of directus_user_emails:
      | id      | user  | address                | contact |
      | <work>  | <own> | work-<run>@example.com | true    |
      | <gmail> | <own> | own-<run>@gmail.com    | false   |
    And the rows of directus_user_identities:
      | id           | user  | kind      | value   | email   |
      | <work-proof> | <own> | mail-link | <work>  | <work>  |
      | <google>     | <own> | google    | g-<run> | <gmail> |
    Then these requests get these responses:
      | request                | response                                 |
      | method: PATCH          | code: 400                                |+
      | path: /users/<own>     | body:                                    |
      | payload:               |   errors:                                |
      |   emails:              |     - message: >-                        |
      |     - id: <work>       |         Invalid payload. The identity    |
      |   identities:          |         "<google>" points at the address |
      |     - id: <work-proof> |         "<gmail>", which the payload     |
      |     - id: <google>     |         removes.                         |
      | method: GET            | code: 200                                |+
      | path: /users/<own>     | body:                                    |
      | query:                 |   data:                                  |
      |   fields:              |     emails:                              |
      |     - emails.id        |       - id: <gmail>                      |
      |     - identities.id    |       - id: <work>                       |
      |   deep:                |     identities:                          |
      |     emails:            |       - id: <google>                     |
      |       _sort: address   |       - id: <work-proof>                 |
      |     identities:        |                                          |
      |       _sort: kind      |                                          |

  Scenario: an added address is logged with who added it, and the ip (302 B)
    Given the rows of directus_users:
      | id    | password                                                              |
      | <own> | $argon2id$v=19$m=1024,p=1,t=1$BcPsdrIsNpFpkpLtDh95FA$PyzvmEPs65/hmc0s |
    And the rows of directus_user_emails:
      | id     | user  | address                | contact |
      | <work> | <own> | work-<run>@example.com | true    |
    Then these requests get these responses:
      | request                            | response                             |
      | as: public                         | code: 204                            |+
      | method: POST                       |                                      |
      | path: /users/emails/verify         |                                      |
      | headers:                           |                                      |
      |   X-Forwarded-For: 198.51.100.71   |                                      |
      | payload:                           |                                      |
      |   token: !jwt                      |                                      |
      |     user: <own>                    |                                      |
      |     address: new-<run>@example.com |                                      |
      |     flow: add                      |                                      |
      |     scope: email-verification      |                                      |
      |     iat: 4102444800                |                                      |
      |   password: first-password         |                                      |
      | method: GET                        | code: 200                            |+
      | path: /auth-events                 | body:                                |
      | query:                             |   data:                              |
      |   fields:                          |     - event: address_add             |
      |     - event                        |       address: new-<run>@example.com |
      |     - address                      |       user_created: <own>            |
      |     - user_created                 |       ip: 198.51.100.71              |
      |     - ip                           |                                      |
      |   filter[to_user][_eq]: <own>      |                                      |

  Scenario: removing the SSO identity proving an address unverifies it (82 A')
    Given the rows of directus_users:
      | id    | password                                                              |
      | <own> | $argon2id$v=19$m=1024,p=1,t=1$BcPsdrIsNpFpkpLtDh95FA$PyzvmEPs65/hmc0s |
    And the rows of directus_user_emails:
      | id           | user  | address                | contact | date_created |
      | <mailed>     | <own> | mail-<run>@example.com | true    | 2026-01-01   |
      | <sso-proven> | <own> | sso-<run>@example.com  | false   | 2026-01-02   |
    And the rows of directus_user_identities:
      | id           | user  | kind      | value         | email        |
      | <mail-proof> | <own> | mail-link | <mailed>      | <mailed>     |
      | <sso>        | <own> | saml      | subject-<run> | <sso-proven> |
    Then these requests get these responses:
      | request                                 | response                       |
      | method: PATCH                           | code: 200                      |+
      | path: /users/<own>                      |                                |
      | payload:                                |                                |
      |   emails:                               |                                |
      |     update:                             |                                |
      |       - id: <sso-proven>                |                                |
      |         contact: true                   |                                |
      | method: PATCH                           | code: 200                      |+
      | path: /users/<own>                      |                                |
      | payload:                                |                                |
      |   emails:                               |                                |
      |     update:                             |                                |
      |       - id: <mailed>                    |                                |
      |         contact: true                   |                                |
      | method: POST                            | code: 200                      |+
      | path: /auth/login/email                 |                                |
      | payload:                                |                                |
      |   email: mail-<run>@example.com         |                                |
      |   password: first-password              |                                |
      |   mode: session                         |                                |
      | remember_session: own-session           |                                |
      | as: <own-session>                       | code: 204                      |+
      | method: POST                            |                                |
      | path: /auth/reauthenticate              |                                |
      | payload:                                |                                |
      |   password: first-password              |                                |
      | as: <own-session>                       | code: 204                      |+
      | method: DELETE                          |                                |
      | path: /users/me/identities/<sso>        |                                |
      | method: PATCH                           | code: 400                      |+
      | path: /users/<own>                      | body:                          |
      | payload:                                |   errors:                      |
      |   emails:                               |     - message: >-              |
      |     update:                             |         Invalid payload. The   |
      |       - id: <sso-proven>                |         address "<sso-proven>" |
      |         contact: true                   |         is not verified.       |

  Scenario: removing the last login proving the contact flags a proved one (238.1 A)
    Given the rows of directus_users:
      | id    | password                                                              |
      | <own> | $argon2id$v=19$m=1024,p=1,t=1$BcPsdrIsNpFpkpLtDh95FA$PyzvmEPs65/hmc0s |
    And the rows of directus_user_emails:
      | id     | user  | address                | contact | date_created |
      | <work> | <own> | work-<run>@example.com | true    | 2026-01-01   |
      | <home> | <own> | home-<run>@example.com | false   | 2026-01-02   |
    And the rows of directus_user_identities:
      | id     | user  | kind      | value         | email  |
      | <sso>  | <own> | saml      | subject-<run> | <work> |
      | <link> | <own> | mail-link | <home>        | <home> |
    Then these requests get these responses:
      | request                          | response                                     |
      | method: POST                     | code: 200                                    |+
      | path: /auth/login/email          |                                              |
      | payload:                         |                                              |
      |   email: work-<run>@example.com  |                                              |
      |   password: first-password       |                                              |
      |   mode: session                  |                                              |
      | remember_session: own-session    |                                              |
      | as: <own-session>                | code: 204                                    |+
      | method: POST                     |                                              |
      | path: /auth/reauthenticate       |                                              |
      | payload:                         |                                              |
      |   password: first-password       |                                              |
      | as: <own-session>                | code: 204                                    |+
      | method: DELETE                   |                                              |
      | path: /users/me/identities/<sso> |                                              |
      | method: GET                      | code: 200                                    |+
      | path: /users/<own>               | body:                                        |
      | query:                           |   data:                                      |
      |   fields:                        |     emails:                                  |
      |     - emails.address             |       - address: >-                          |
      |     - emails.contact             |           work-<run>@example.com             |
      |   deep:                          |         contact: false                       |
      |     emails:                      |       - address: >-                          |
      |       _sort: date_created        |           home-<run>@example.com             |
      |                                  |         contact: true                        |
      | method: GET                      | code: 200                                    |+
      | path: /notifications             | body:                                        |
      | query:                           |   data:                                      |
      |   filter:                        |     - subject: >-                            |
      |     recipient:                   |         Your contact email is now            |
      |       _eq: <own>                 |         home-<run>@example.com               |
      |   fields:                        |       message: >-                            |
      |     - subject                    |         You removed Saml, the last login     |
      |     - message                    |         that verified                        |
      |                                  |         work-<run>@example.com. Your contact |
      |                                  |         email now becomes                    |
      |                                  |         home-<run>@example.com.              |

  Scenario: an admin removing that login flags it too, told who removed it (238.1 A)
    Given the rows of directus_users:
      | id    |
      | <own> |
    And the rows of directus_user_emails:
      | id     | user  | address                | contact | date_created |
      | <work> | <own> | work-<run>@example.com | true    | 2026-01-01   |
      | <home> | <own> | home-<run>@example.com | false   | 2026-01-02   |
    And the rows of directus_user_identities:
      | id     | user  | kind      | value         | email  |
      | <sso>  | <own> | saml      | subject-<run> | <work> |
      | <link> | <own> | mail-link | <home>        | <home> |
    Then these requests get these responses:
      | request                   | response                                     |
      | method: PATCH             | code: 200                                    |+
      | path: /users/<own>        |                                              |
      | payload:                  |                                              |
      |   identities:             |                                              |
      |     delete:               |                                              |
      |       - <sso>             |                                              |
      | method: GET               | code: 200                                    |+
      | path: /users/<own>        | body:                                        |
      | query:                    |   data:                                      |
      |   fields:                 |     emails:                                  |
      |     - emails.address      |       - address: >-                          |
      |     - emails.contact      |           work-<run>@example.com             |
      |   deep:                   |         contact: false                       |
      |     emails:               |       - address: >-                          |
      |       _sort: date_created |           home-<run>@example.com             |
      |                           |         contact: true                        |
      | method: GET               | code: 200                                    |+
      | path: /notifications      | body:                                        |
      | query:                    |   data:                                      |
      |   filter:                 |     - subject: >-                            |
      |     recipient:            |         Your contact email is now            |
      |       _eq: <own>          |         home-<run>@example.com               |
      |   fields:                 |       message: >-                            |
      |     - subject             |         An administrator removed Saml, the   |
      |     - message             |         last login that verified             |
      |                           |         work-<run>@example.com. Your contact |
      |                           |         email now becomes                    |
      |                           |         home-<run>@example.com.              |

  Scenario: an admin removing a mail-link proof tells the owner, naming no login (242 A)
    Given the rows of directus_users:
      | id    |
      | <own> |
    And the rows of directus_user_emails:
      | id     | user  | address                | contact | date_created |
      | <work> | <own> | work-<run>@example.com | true    | 2026-01-01   |
      | <home> | <own> | home-<run>@example.com | false   | 2026-01-02   |
    And the rows of directus_user_identities:
      | id     | user  | kind      | value         | email  |
      | <link> | <own> | mail-link | <work>        | <work> |
      | <sso>  | <own> | saml      | subject-<run> | <home> |
    Then these requests get these responses:
      | request              | response                                     |
      | method: PATCH        | code: 200                                    |+
      | path: /users/<own>   |                                              |
      | payload:             |                                              |
      |   identities:        |                                              |
      |     delete:          |                                              |
      |       - <link>       |                                              |
      | method: GET          | code: 200                                    |+
      | path: /notifications | body:                                        |
      | query:               |   data:                                      |
      |   filter:            |     - subject: >-                            |
      |     recipient:       |         Your contact email is now            |
      |       _eq: <own>     |         home-<run>@example.com               |
      |   fields:            |       message: >-                            |
      |     - subject        |         An administrator removed the         |
      |     - message        |         verification of                      |
      |                      |         work-<run>@example.com. Your contact |
      |                      |         email now becomes                    |
      |                      |         home-<run>@example.com.              |

  Scenario: an admin removing two logins flags the address neither proved (238.1 A)
    Given the rows of directus_users:
      | id    |
      | <own> |
    And the rows of directus_user_emails:
      | id      | user  | address                 | contact | date_created |
      | <work>  | <own> | work-<run>@example.com  | true    | 2026-01-01   |
      | <home>  | <own> | home-<run>@example.com  | false   | 2026-01-02   |
      | <third> | <own> | third-<run>@example.com | false   | 2026-01-03   |
    And the rows of directus_user_identities:
      | id       | user  | kind      | value         | email   |
      | <sso>    | <own> | saml      | subject-<run> | <work>  |
      | <github> | <own> | github    | octocat-<run> | <home>  |
      | <link>   | <own> | mail-link | <third>       | <third> |
    Then these requests get these responses:
      | request                   | response                                     |
      | method: PATCH             | code: 200                                    |+
      | path: /users/<own>        |                                              |
      | payload:                  |                                              |
      |   identities:             |                                              |
      |     delete:               |                                              |
      |       - <sso>             |                                              |
      |       - <github>          |                                              |
      | method: GET               | code: 200                                    |+
      | path: /users/<own>        | body:                                        |
      | query:                    |   data:                                      |
      |   fields:                 |     emails:                                  |
      |     - emails.address      |       - address: >-                          |
      |     - emails.contact      |           work-<run>@example.com             |
      |   deep:                   |         contact: false                       |
      |     emails:               |       - address: >-                          |
      |       _sort: date_created |           home-<run>@example.com             |
      |                           |         contact: false                       |
      |                           |       - address: >-                          |
      |                           |           third-<run>@example.com            |
      |                           |         contact: true                        |
      | method: GET               | code: 200                                    |+
      | path: /notifications      | body:                                        |
      | query:                    |   data:                                      |
      |   filter:                 |     - subject: >-                            |
      |     recipient:            |         Your contact email is now            |
      |       _eq: <own>          |         third-<run>@example.com              |
      |   fields:                 |       message: >-                            |
      |     - subject             |         An administrator removed Saml, the   |
      |     - message             |         last login that verified             |
      |                           |         work-<run>@example.com. Your contact |
      |                           |         email now becomes                    |
      |                           |         third-<run>@example.com.             |

  Scenario: with no other proved address the contact stays, told in the saved language
    Given the rows of directus_users:
      | id    | password                                                              |
      | <own> | $argon2id$v=19$m=1024,p=1,t=1$BcPsdrIsNpFpkpLtDh95FA$PyzvmEPs65/hmc0s |
    And the rows of directus_user_emails:
      | id     | user  | address                | contact | date_created |
      | <work> | <own> | work-<run>@example.com | true    | 2026-01-01   |
      | <home> | <own> | home-<run>@example.com | false   | 2026-01-02   |
    And the rows of directus_user_identities:
      | id     | user  | kind      | value                  | email  |
      | <sso>  | <own> | saml      | subject-<run>          | <work> |
    Then these requests get these responses:
      | request                          | response                                    |
      | method: POST                     | code: 200                                   |+
      | path: /auth/login/email          |                                             |
      | payload:                         |                                             |
      |   email: work-<run>@example.com  |                                             |
      |   password: first-password       |                                             |
      |   mode: session                  |                                             |
      | remember_session: own-session    |                                             |
      | as: <own-session>                | code: 204                                   |+
      | method: POST                     |                                             |
      | path: /auth/reauthenticate       |                                             |
      | payload:                         |                                             |
      |   password: first-password       |                                             |
      | method: PATCH                    | code: 200                                   |+
      | path: /users/<own>               |                                             |
      | payload:                         |                                             |
      |   language: fr-FR                |                                             |
      | as: <own-session>                | code: 204                                   |+
      | method: DELETE                   |                                             |
      | headers:                         |                                             |
      |   Accept-Language: en            |                                             |
      | path: /users/me/identities/<sso> |                                             |
      | method: GET                      | code: 200                                   |+
      | path: /users/<own>               | body:                                       |
      | query:                           |   data:                                     |
      |   fields:                        |     emails:                                 |
      |     - emails.address             |       - address: >-                         |
      |     - emails.contact             |           work-<run>@example.com            |
      |   deep:                          |         contact: true                       |
      |     emails:                      |       - address: >-                         |
      |       _sort: date_created        |           home-<run>@example.com            |
      |                                  |         contact: false                      |
      | method: GET                      | code: 200                                   |+
      | path: /notifications             | body:                                       |
      | query:                           |   data:                                     |
      |   filter:                        |     - subject: >-                           |
      |     recipient:                   |         work-<run>@example.com n'est plus   |
      |       _eq: <own>                 |         vérifiée                            |
      |   fields:                        |       message: >-                           |
      |     - subject                    |         Vous avez retiré Saml, la dernière  |
      |     - message                    |         connexion qui vérifiait             |
      |                                  |         work-<run>@example.com. Votre       |
      |                                  |         e-mail de contact ne reçoit plus de |
      |                                  |         mail tant que vous ne vérifiez pas  |
      |                                  |         une de vos adresses.                |

  Scenario: TFA keeps the last proof of the contact address (433 A)
    Given the rows of directus_users:
      | id    | tfa_secret       |
      | <own> | JBSWY3DPEHPK3PXP |
    And the rows of directus_user_emails:
      | id     | user  | address                | contact | date_created |
      | <work> | <own> | work-<run>@example.com | true    | 2026-01-01   |
    And the rows of directus_user_identities:
      | id      | user  | kind      | value  | email  |
      | <proof> | <own> | mail-link | <work> | <work> |
    And the rows of directus_sessions:
      | token     | user  | login_id | expires              | last_reauthentication |
      | own-<run> | <own> | <login>  | 2100-01-01T00:00:00Z | 2100-01-01T00:00:00Z  |
    Then these requests get these responses:
      | request                            | response                               |
      | as: !jwt                           | code: 400                              |+
      |   id: <own>                        | body:                                  |
      |   role: null                       |   errors:                              |
      |   app_access: true                 |     - message: >-                      |
      |   admin_access: false              |         Invalid payload. The address   |
      |   session: own-<run>               |         "<work>" would stay the        |
      | method: DELETE                     |         contact address unverified:    |
      | path: /users/me/identities/<proof> |         disable TFA first.             |
      | method: PATCH                      | code: 400                              |+
      | path: /users/<own>                 | body:                                  |
      | payload:                           |   errors:                              |
      |   identities:                      |     - message: >-                      |
      |     delete:                        |         Invalid payload. The address   |
      |       - <proof>                    |         "<work>" would stay the        |
      |                                    |         contact address unverified:    |
      |                                    |         disable TFA first.             |
      | method: GET                        | code: 200                              |+
      | path: /users/<own>                 | body:                                  |
      | query:                             |   data:                                |
      |   fields:                          |     contact_email: >-                  |
      |     - contact_email                |       work-<run>@example.com           |
      |     - tfa_secret                   |     tfa_secret: "**********"           |
      |     - identities.kind              |     identities:                        |
      |                                    |       - kind: mail-link                |

  Scenario: TFA lets the proof go once another proved address is the contact (433 A)
    Given the rows of directus_users:
      | id    | tfa_secret       |
      | <own> | JBSWY3DPEHPK3PXP |
    And the rows of directus_user_emails:
      | id     | user  | address                | contact | date_created |
      | <work> | <own> | work-<run>@example.com | true    | 2026-01-01   |
      | <home> | <own> | home-<run>@example.com | false   | 2026-01-02   |
    And the rows of directus_user_identities:
      | id      | user  | kind      | value  | email  |
      | <proof> | <own> | mail-link | <work> | <work> |
      | <link>  | <own> | mail-link | <home> | <home> |
    And the rows of directus_sessions:
      | token     | user  | login_id | expires              | last_reauthentication |
      | own-<run> | <own> | <login>  | 2100-01-01T00:00:00Z | 2100-01-01T00:00:00Z  |
    Then these requests get these responses:
      | request                            | response                               |
      | as: !jwt                           | code: 204                              |+
      |   id: <own>                        |                                        |
      |   role: null                       |                                        |
      |   app_access: true                 |                                        |
      |   admin_access: false              |                                        |
      |   session: own-<run>               |                                        |
      | method: DELETE                     |                                        |
      | path: /users/me/identities/<proof> |                                        |
      | method: GET                        | code: 200                              |+
      | path: /users/<own>                 | body:                                  |
      | query:                             |   data:                                |
      |   fields:                          |     contact_email: >-                  |
      |     - contact_email                |       home-<run>@example.com           |
      |     - tfa_secret                   |     tfa_secret: "**********"           |

  Scenario: an account saving no language is told in the language of its request
    Given the rows of directus_users:
      | id    | password                                                              |
      | <own> | $argon2id$v=19$m=1024,p=1,t=1$BcPsdrIsNpFpkpLtDh95FA$PyzvmEPs65/hmc0s |
    And the rows of directus_user_emails:
      | id     | user  | address                | contact | date_created |
      | <work> | <own> | work-<run>@example.com | true    | 2026-01-01   |
      | <home> | <own> | home-<run>@example.com | false   | 2026-01-02   |
    And the rows of directus_user_identities:
      | id     | user  | kind      | value         | email  |
      | <sso>  | <own> | saml      | subject-<run> | <work> |
      | <link> | <own> | mail-link | <home>        | <home> |
    Then these requests get these responses:
      | request                          | response                                   |
      | method: POST                     | code: 200                                  |+
      | path: /auth/login/email          |                                            |
      | payload:                         |                                            |
      |   email: work-<run>@example.com  |                                            |
      |   password: first-password       |                                            |
      |   mode: session                  |                                            |
      | remember_session: own-session    |                                            |
      | as: <own-session>                | code: 204                                  |+
      | method: POST                     |                                            |
      | path: /auth/reauthenticate       |                                            |
      | payload:                         |                                            |
      |   password: first-password       |                                            |
      | as: <own-session>                | code: 204                                  |+
      | method: DELETE                   |                                            |
      | headers:                         |                                            |
      |   Accept-Language: fr-FR         |                                            |
      | path: /users/me/identities/<sso> |                                            |
      | method: GET                      | code: 200                                  |+
      | path: /users/<own>               | body:                                      |
      | query:                           |   data:                                    |
      |   fields:                        |     emails:                                |
      |     - emails.address             |       - address: >-                        |
      |     - emails.contact             |           work-<run>@example.com           |
      |   deep:                          |         contact: false                     |
      |     emails:                      |       - address: >-                        |
      |       _sort: date_created        |           home-<run>@example.com           |
      |                                  |         contact: true                      |
      | method: GET                      | code: 200                                  |+
      | path: /notifications             | body:                                      |
      | query:                           |   data:                                    |
      |   filter:                        |     - subject: >-                          |
      |     recipient:                   |         Votre e-mail de contact est        |
      |       _eq: <own>                 |         désormais home-<run>@example.com   |
      |   fields:                        |       message: >-                          |
      |     - subject                    |         Vous avez retiré Saml, la dernière |
      |     - message                    |         connexion qui vérifiait            |
      |                                  |         work-<run>@example.com. Votre      |
      |                                  |         e-mail de contact devient          |
      |                                  |         home-<run>@example.com.            |

  Scenario: an import leaving an account no contact address is refused (334 B)
    Given the rows of directus_users:
      | id    |
      | <ada> |
    Then these requests get these responses:
      | request                                    | response                           |
      | method: POST                               | code: 400                          |+
      | path: /utils/import/directus_user_emails   | body:                              |
      | file:                                      |   errors:                          |
      |   name: emails.json                        |     - message: >-                  |
      |   content: >-                              |         Invalid payload. The       |
      |     [{ "id": "<home>",                     |         address "<home>" is the    |
      |     "user": "<ada>",                       |         account's contact address: |
      |     "address": "home-<run>@example.com",   |         flag another one contact   |
      |     "contact": false }]                    |         instead.                   |
      | method: POST                               | code: 400                          |+
      | path: /utils/import/directus_user_emails   | body:                              |
      | file:                                      |   errors:                          |
      |   name: emails.json                        |     - message: >-                  |
      |   content: >-                              |         Invalid payload. The       |
      |     [{ "id": "<home>",                     |         address "<home>" is the    |
      |     "user": "<ada>",                       |         account's contact address: |
      |     "address": "home-<run>@example.com",   |         flag another one contact   |
      |     "contact": false },                    |         instead.                   |
      |     { "id": "<work>",                      |                                    |
      |     "user": "<ada>",                       |                                    |
      |     "address": "work-<run>@example.com",   |                                    |
      |     "contact": false }]                    |                                    |
      | method: GET                                | code: 200                          |+
      | path: /users/<ada>                         | body:                              |
      | query:                                     |   data:                            |
      |   fields:                                  |     emails: []                     |
      |     - emails.id                            |                                    |
      |     - emails.contact                       |                                    |
      | method: POST                               | code: 200                          |+
      | path: /utils/import/directus_user_emails   |                                    |
      | file:                                      |                                    |
      |   name: emails.json                        |                                    |
      |   content: >-                              |                                    |
      |     [{ "id": "<home>",                     |                                    |
      |     "user": "<ada>",                       |                                    |
      |     "address": "home-<run>@example.com" }] |                                    |
      | method: GET                                | code: 200                          |+
      | path: /users/<ada>                         | body:                              |
      | query:                                     |   data:                            |
      |   fields:                                  |     emails:                        |
      |     - emails.id                            |       - id: <home>                 |
      |     - emails.contact                       |         contact: true              |

  Scenario: an import of accounts refuses an only address not contact (334 B, 351)
    Then these requests get these responses:
      | request                                    | response                           |
      | method: POST                               | code: 400                          |+
      | path: /utils/import/directus_users         | body:                              |
      | file:                                      |   errors:                          |
      |   name: users.json                         |     - message: >-                  |
      |   content: >-                              |         Invalid payload. The       |
      |     [{ "id": "<ada>",                      |         address "<home>" is the    |
      |     "emails": [{ "id": "<home>",           |         account's contact address: |
      |     "address": "home-<run>@example.com",   |         flag another one contact   |
      |     "contact": false }] }]                 |         instead.                   |
      | method: POST                               | code: 400                          |+
      | path: /utils/import/directus_users         | body:                              |
      | file:                                      |   errors:                          |
      |   name: users.json                         |     - message: >-                  |
      |   content: >-                              |         Invalid payload. The       |
      |     [{ "id": "<ada>",                      |         address "<home>" is the    |
      |     "emails": [{ "id": "<home>",           |         account's contact address: |
      |     "address": "home-<run>@example.com",   |         flag another one contact   |
      |     "contact": false }] }]                 |         instead.                   |
      | method: GET                                | code: 200                          |+
      | path: /users                               | body:                              |
      | query:                                     |   data: []                         |
      |   filter:                                  |                                    |
      |     id:                                    |                                    |
      |       _eq: <ada>                           |                                    |
      |   fields:                                  |                                    |
      |     - emails.address                       |                                    |
      |     - emails.contact                       |                                    |
      | method: POST                               | code: 200                          |+
      | path: /utils/import/directus_users         |                                    |
      | file:                                      |                                    |
      |   name: users.json                         |                                    |
      |   content: >-                              |                                    |
      |     [{ "id": "<ada>",                      |                                    |
      |     "emails": [{ "id": "<home>",           |                                    |
      |     "address": "home-<run>@example.com"    |                                    |
      |     }] }]                                  |                                    |
      | method: POST                               | code: 200                          |+
      | path: /utils/import/directus_users         |                                    |
      | file:                                      |                                    |
      |   name: users.json                         |                                    |
      |   content: >-                              |                                    |
      |     [{ "id": "<ada>",                      |                                    |
      |     "emails": [{ "id": "<home>",           |                                    |
      |     "address": "home-<run>@example.com"    |                                    |
      |     }] }]                                  |                                    |
      | method: GET                                | code: 200                          |+
      | path: /users                               | body:                              |
      | query:                                     |   data:                            |
      |   filter:                                  |     - emails:                      |
      |     id:                                    |         - address: >-              |
      |       _eq: <ada>                           |             home-<run>@example.com |
      |   fields:                                  |           contact: true            |
      |     - emails.address                       |                                    |
      |     - emails.contact                       |                                    |
      | method: POST                               | code: 200                          |+
      | path: /utils/import/directus_users         |                                    |
      | file:                                      |                                    |
      |   name: users.json                         |                                    |
      |   content: >-                              |                                    |
      |     [{ "id": "<ada>",                      |                                    |
      |     "emails": [{ "id": "<home>",           |                                    |
      |     "contact": false }] },                 |                                    |
      |     { "id": "<ada>",                       |                                    |
      |     "emails": [{ "id": "<home>",           |                                    |
      |     "contact": false },                    |                                    |
      |     { "id": "<work>",                      |                                    |
      |     "address": "work-<run>@example.com",   |                                    |
      |     "contact": true }] }]                  |                                    |
      | method: GET                                | code: 200                          |+
      | path: /users/<ada>                         | body:                              |
      | query:                                     |   data:                            |
      |   fields:                                  |     emails:                        |
      |     - emails.address                       |       - address: >-                |
      |     - emails.contact                       |           home-<run>@example.com   |
      |   deep:                                    |         contact: false             |
      |     emails:                                |       - address: >-                |
      |       _sort: address                       |           work-<run>@example.com   |
      |                                            |         contact: true              |

  Scenario: an import flags the contact address, whatever the row order (319 A)
    Given the rows of directus_users:
      | id    |
      | <ada> |
      | <bob> |
    Then these requests get these responses:
      | request                                   | response                            |
      | method: POST                              | code: 200                           |+
      | path: /utils/import/directus_user_emails  |                                     |
      | file:                                     |                                     |
      |   name: emails.json                       |                                     |
      |   content: >-                             |                                     |
      |     [{ "id": "<home>",                    |                                     |
      |     "user": "<ada>",                      |                                     |
      |     "address": "home-<run>@example.com",  |                                     |
      |     "contact": false },                   |                                     |
      |     { "id": "<work>",                     |                                     |
      |     "user": "<ada>",                      |                                     |
      |     "address": "work-<run>@example.com",  |                                     |
      |     "contact": true }]                    |                                     |
      | method: GET                               | code: 200                           |+
      | path: /users/<ada>                        | body:                               |
      | query:                                    |   data:                             |
      |   fields:                                 |     contact_email: >-               |
      |     - contact_email                       |       work-<run>@example.com        |
      |     - emails.id                           |     emails:                         |
      |     - emails.contact                      |       - id: <home>                  |
      |   deep:                                   |         contact: false              |
      |     emails:                               |       - id: <work>                  |
      |       _sort: address                      |         contact: true               |
      | method: POST                              | code: 200                           |+
      | path: /utils/import/directus_user_emails  |                                     |
      | file:                                     |                                     |
      |   name: emails.json                       |                                     |
      |   content: >-                             |                                     |
      |     [{ "id": "<home>",                    |                                     |
      |     "user": "<ada>",                      |                                     |
      |     "address": "home-<run>@example.com",  |                                     |
      |     "contact": false },                   |                                     |
      |     { "id": "<work>",                     |                                     |
      |     "user": "<ada>",                      |                                     |
      |     "address": "work-<run>@example.com",  |                                     |
      |     "contact": true }]                    |                                     |
      | method: GET                               | code: 200                           |+
      | path: /users/<ada>                        | body:                               |
      | query:                                    |   data:                             |
      |   fields:                                 |     contact_email: >-               |
      |     - contact_email                       |       work-<run>@example.com        |
      |     - emails.id                           |     emails:                         |
      |     - emails.contact                      |       - id: <home>                  |
      |   deep:                                   |         contact: false              |
      |     emails:                               |       - id: <work>                  |
      |       _sort: address                      |         contact: true               |
      | method: POST                              | code: 400                           |+
      | path: /utils/import/directus_user_emails  | body:                               |
      | file:                                     |   errors:                           |
      |   name: emails.json                       |     - message: >-                   |
      |   content: >-                             |         Invalid payload. An         |
      |     [{ "id": "<first>",                   |         account flags only one of   |
      |     "user": "<bob>",                      |         its addresses "contact".    |
      |     "address": "first-<run>@example.com", |                                     |
      |     "contact": true },                    |                                     |
      |     { "id": "<second>",                   |                                     |
      |     "user": "<bob>",                      |                                     |
      |     "address": "last-<run>@example.com",  |                                     |
      |     "contact": true }]                    |                                     |
      | method: GET                               | code: 200                           |+
      | path: /users/<bob>                        | body:                               |
      | query:                                    |   data:                             |
      |   fields: contact_email                   |     contact_email: null             |

  Scenario: an import moves the contact flag between stored addresses (319 A)
    Given the rows of directus_users:
      | id    |
      | <ada> |
    And the rows of directus_user_emails:
      | id     | user  | address                | contact |
      | <home> | <ada> | home-<run>@example.com | true    |
      | <work> | <ada> | work-<run>@example.com | false   |
    And the rows of directus_user_identities:
      | id           | user  | kind      | value  | email  |
      | <home-proof> | <ada> | mail-link | <home> | <home> |
      | <work-proof> | <ada> | mail-link | <work> | <work> |
    Then these requests get these responses:
      | request                                  | response               |
      | method: POST                             | code: 200              |+
      | path: /utils/import/directus_user_emails |                        |
      | file:                                    |                        |
      |   name: emails.json                      |                        |
      |   content: >-                            |                        |
      |     [{ "id": "<home>",                   |                        |
      |     "contact": false },                  |                        |
      |     { "id": "<work>",                    |                        |
      |     "contact": true }]                   |                        |
      | method: GET                              | code: 200              |+
      | path: /users/<ada>                       | body:                  |
      | query:                                   |   data:                |
      |   fields:                                |     emails:            |
      |     - emails.id                          |       - id: <home>     |
      |     - emails.contact                     |         contact: false |
      |   deep:                                  |       - id: <work>     |
      |     emails:                              |         contact: true  |
      |       _sort: address                     |                        |
      | method: POST                             | code: 200              |+
      | path: /utils/import/directus_user_emails |                        |
      | file:                                    |                        |
      |   name: emails.csv                       |                        |
      |   content: "id,contact\\n\               |                        |
      |     <home>,true\\n"                      |                        |
      | method: GET                              | code: 200              |+
      | path: /users/<ada>                       | body:                  |
      | query:                                   |   data:                |
      |   fields:                                |     emails:            |
      |     - emails.id                          |       - id: <home>     |
      |     - emails.contact                     |         contact: true  |
      |   deep:                                  |       - id: <work>     |
      |     emails:                              |         contact: false |
      |       _sort: address                     |                        |

  Scenario: an import whose address key is no uuid is refused
    Then these requests get these responses:
      | request                                  | response                             |
      | method: POST                             | code: 400                            |+
      | path: /utils/import/directus_user_emails | body:                                |
      | file:                                    |   errors:                            |
      |   name: emails.json                      |     - message: >-                    |
      |   content: >-                            |         Invalid payload. Primary key |
      |     [{ "id": "home",                     |         of directus_user_emails must |
      |     "address": "home-<run>@example.com", |         be a uuid instead of "home". |
      |     "contact": true }]                   |                                      |

  Scenario: an import whose row names its user by no uuid is refused
    Then these requests get these responses:
      | request                                      | response                    |
      | method: POST                                 | code: 400                   |+
      | path: /utils/import/directus_user_emails     | body:                       |
      | file:                                        |   errors:                   |
      |   name: emails.json                          |     - message: >-           |
      |   content: >-                                |         Invalid payload.    |
      |     [{ "user": "home",                       |         Primary key of      |
      |     "address": "away-<run>@example.com",     |         directus_users must |
      |     "contact": true }]                       |         be a uuid instead   |
      |                                              |         of "home".          |
      | method: POST                                 | code: 400                   |+
      | path: /utils/import/directus_user_emails     | body:                       |
      | file:                                        |   errors:                   |
      |   name: emails.json                          |     - message: >-           |
      |   content: >-                                |         Invalid payload.    |
      |     [{ "user": { "id": "home" },             |         Primary key of      |
      |     "address": "away-<run>@example.com" }]   |         directus_users must |
      |                                              |         be a uuid instead   |
      |                                              |         of "home".          |
      | method: POST                                 | code: 400                   |+
      | path: /utils/import/directus_user_emails     | body:                       |
      | file:                                        |   errors:                   |
      |   name: emails.json                          |     - message: >-           |
      |   content: >-                                |         Invalid payload.    |
      |     [{ "user": 7,                            |         Primary key of      |
      |     "address": "away-<run>@example.com" }]   |         directus_users must |
      |                                              |         be a uuid instead   |
      |                                              |         of 7.               |
      | method: POST                                 | code: 400                   |+
      | path: /utils/import/directus_user_identities | body:                       |
      | file:                                        |   errors:                   |
      |   name: identities.json                      |     - message: >-           |
      |   content: >-                                |         Invalid payload.    |
      |     [{ "user": "home",                       |         Primary key of      |
      |     "kind": "mockoauth",                     |         directus_users must |
      |     "value": "away-<run>" }]                 |         be a uuid instead   |
      |                                              |         of "home".          |
      | method: POST                                 | code: 400                   |+
      | path: /utils/import/directus_user_identities | body:                       |
      | file:                                        |   errors:                   |
      |   name: identities.json                      |     - message: >-           |
      |   content: >-                                |         Invalid payload.    |
      |     [{ "user": "<ada>",                      |         Primary key of      |
      |     "kind": "mockoauth",                     |         directus_users must |
      |     "value": "away-<run>",                   |         be a uuid instead   |
      |     "user_verified": "home" }]               |         of "home".          |
