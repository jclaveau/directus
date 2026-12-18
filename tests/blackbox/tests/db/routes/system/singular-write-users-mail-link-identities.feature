Feature: A mailed link proves its address by a mail-link identity

  - An address is verified while an identity points at it: the SSO identity
    its provider proved it by, or the `mail-link` identity a mailed link
    writes. The identity holds the address lower-cased, who verified it and
    when.
  - A `mail-link` identity logs in to nothing: its owner removes the address,
    never the proof alone.
  - Removing the last login that proves the primary address flags the oldest
    other proved address primary, if any, and a notification tells the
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
      | id            | user  | address               | primary |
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
      |     - identities.value               |         value: >-                   |
      |     - identities.email.address       |           added-<run>@example.com   |
      |     - identities.user_verified       |         email:                      |
      |                                      |           address: >-               |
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
      | request                               | response                           |
      | method: POST                          | code: 204                          |+
      | path: /users/register/email           |                                    |
      | headers:                              |                                    |
      |   X-Forwarded-For: 198.51.100.61      |                                    |
      | payload:                              |                                    |
      |   email: signed-<run>@example.com     |                                    |
      |   password: registered-password       |                                    |
      | method: GET                           | code: 200                          |+
      | path: /users                          | body:                              |
      | query:                                |   data:                            |
      |   fields: id,identities.kind          |     - identities: []               |
      |   filter[emails][address][_eq]: >-    |                                    |
      |     signed-<run>@example.com          |                                    |
      | remember: registered-user             |                                    |
      | method: POST                          | code: 204                          |+
      | path: /users/emails/verify            |                                    |
      | payload:                              |                                    |
      |   token: !jwt                         |                                    |
      |     user: <registered-user>           |                                    |
      |     address: signed-<run>@example.com |                                    |
      |     flow: sign-up                     |                                    |
      |     scope: email-verification         |                                    |
      |   password: registered-password       |                                    |
      | method: GET                           | code: 200                          |+
      | path: /users/<registered-user>        | body:                              |
      | query:                                |   data:                            |
      |   fields:                             |     status: active                 |
      |     - status                          |     identities:                    |
      |     - identities.kind                 |       - kind: mail-link            |
      |     - identities.value                |         value: >-                  |
      |                                       |           signed-<run>@example.com |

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
      | id           | user   | address                 |
      | <user-email> | <user> | reset-<run>@example.com |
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

  Scenario: an account registered from a reset mail holds a mail-link identity
    Given these requests are sent:
      | request                                  | response  |
      | method: PATCH                            | code: 200 |+
      | path: /settings                          |           |
      | payload:                                 |           |
      |   public_registration: true              |           |
      |   public_registration_email_filter: null |           |
    Then these requests get these responses:
      | request                              | response                           |
      | method: POST                         | code: 200                          |+
      | path: /users/register/proven-address |                                    |
      | payload:                             |                                    |
      |   proof: !jwt                        |                                    |
      |     address: free-<run>@example.com  |                                    |
      |     providers: [email]               |                                    |
      |     canRegister: true                |                                    |
      |     scope: address-proof             |                                    |
      |   password: owner-password           |                                    |
      | method: GET                          | code: 200                          |+
      | path: /users                         | body:                              |
      | query:                               |   data:                            |
      |   fields:                            |     - identities:                  |
      |     - identities.kind                |         - kind: mail-link          |
      |     - identities.value               |           value: >-                |
      |   filter[emails][address][_eq]: >-   |             free-<run>@example.com |
      |     free-<run>@example.com           |                                    |

  Scenario: an admin's verified address is proven by a mail-link identity (90, 91 A')
    Given the rows of directus_users:
      | id     |
      | <user> |
    And the rows of directus_user_emails:
      | id      | user   | address                 | primary |
      | <first> | <user> | first-<run>@example.com | true    |
    Then these requests get these responses:
      | request                                  | response                          |
      | method: PATCH                            | code: 200                         |+
      | path: /users/<user>                      |                                   |
      | payload:                                 |                                   |
      |   emails:                                |                                   |
      |     create:                              |                                   |
      |       - address: stamp-<run>@example.com |                                   |
      |         verified: true                   |                                   |
      |       - address: dated-<run>@example.com |                                   |
      |         verified: true                   |                                   |
      |         date_verified: >-                |                                   |
      |           2026-01-01T00:00:00.000Z       |                                   |
      | method: GET                              | code: 200                         |+
      | path: /users/<user>                      | body:                             |
      | query:                                   |   data:                           |
      |   fields:                                |     identities:                   |
      |     - identities.value                   |       - value: >-                 |
      |     - identities.kind                    |           dated-<run>@example.com |
      |   deep:                                  |         kind: mail-link           |
      |     identities:                          |       - value: >-                 |
      |       _sort: value                       |           stamp-<run>@example.com |
      |       _filter:                           |         kind: mail-link           |
      |         user_verified:                   |                                   |
      |           _eq: $CURRENT_USER             |                                   |
      | method: GET                              | code: 200                         |+
      | path: /users/<user>                      | body:                             |
      | query:                                   |   data:                           |
      |   fields:                                |     identities:                   |
      |     - identities.value                   |       - value: >-                 |
      |   deep:                                  |           dated-<run>@example.com |
      |     identities:                          |                                   |
      |       _filter:                           |                                   |
      |         date_created:                    |                                   |
      |           _lt: 2026-01-02                |                                   |

  Scenario: an admin's create of a mail-link identity is refused (241 A)
    Given the rows of directus_users:
      | id    | password                                                              |
      | <own> | $argon2id$v=19$m=1024,p=1,t=1$BcPsdrIsNpFpkpLtDh95FA$PyzvmEPs65/hmc0s |
    And the rows of directus_user_emails:
      | id            | user  | address                 | primary |
      | <own-address> | <own> | own-<run>@example.com   | true    |
      | <claim>       | <own> | claim-<run>@example.com | false   |
    Then these requests get these responses:
      | request                                | response                             |
      | method: PATCH                          | code: 400                            |+
      | path: /users/<own>                     | body:                                |
      | payload:                               |   errors:                            |
      |   identities:                          |     - message: >-                    |
      |     create:                            |         Invalid payload. A mail-link |
      |       - kind: mail-link                |         identity proves an address:  |
      |         value: claim-<run>@example.com |         send its "verified" instead. |
      | method: POST                           | code: 204                            |+
      | path: /users/emails/verify             |                                      |
      | payload:                               |                                      |
      |   token: !jwt                          |                                      |
      |     user: <own>                        |                                      |
      |     address: claim-<run>@example.com   |                                      |
      |     flow: add                          |                                      |
      |     scope: email-verification          |                                      |
      |   password: first-password             |                                      |
      | method: GET                            | code: 200                            |+
      | path: /users/<own>                     | body:                                |
      | query:                                 |   data:                              |
      |   fields: identities.email             |     identities:                      |
      |                                        |       - email: <claim>               |

  Scenario: a user removes the address a mail-link identity proves, never the proof
    Given the rows of directus_users:
      | id    | password                                                              |
      | <own> | $argon2id$v=19$m=1024,p=1,t=1$BcPsdrIsNpFpkpLtDh95FA$PyzvmEPs65/hmc0s |
    And the rows of directus_user_emails:
      | id            | user  | address                 | primary |
      | <own-address> | <own> | own-<run>@example.com   | true    |
      | <old-address> | <own> | other-<run>@example.com | false   |
    And the rows of directus_user_identities:
      | id          | user  | kind      | value                   | email         |
      | <own-proof> | <own> | mail-link | own-<run>@example.com   | <own-address> |
      | <old-proof> | <own> | mail-link | other-<run>@example.com | <old-address> |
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
      | as: <own-session>                      | code: 400                      |+
      | method: DELETE                         | body:                          |
      | path: /users/me/identities/<own-proof> |   errors:                      |
      |                                        |     - message: >-              |
      |                                        |         Invalid payload. The   |
      |                                        |         identity "<own-proof>" |
      |                                        |         proves an address:     |
      |                                        |         remove the address     |
      |                                        |         instead.               |
      | as: <own-session>                      | code: 204                      |+
      | method: DELETE                         |                                |
      | path: /users/me/emails/<old-address>   |                                |
      | method: GET                            | code: 200                      |+
      | path: /users/<own>                     | body:                          |
      | query:                                 |   data:                        |
      |   fields:                              |     identities:                |
      |     - identities.id                    |       - id: <own-proof>        |

  Scenario: removing the SSO identity proving an address unverifies it (82 A')
    Given the rows of directus_users:
      | id    | password                                                              |
      | <own> | $argon2id$v=19$m=1024,p=1,t=1$BcPsdrIsNpFpkpLtDh95FA$PyzvmEPs65/hmc0s |
    And the rows of directus_user_emails:
      | id           | user  | address                | primary | date_created |
      | <mailed>     | <own> | mail-<run>@example.com | true    | 2026-01-01   |
      | <sso-proven> | <own> | sso-<run>@example.com  | false   | 2026-01-02   |
    And the rows of directus_user_identities:
      | id           | user  | kind      | value                  | email        |
      | <mail-proof> | <own> | mail-link | mail-<run>@example.com | <mailed>     |
      | <sso>        | <own> | saml      | subject-<run>          | <sso-proven> |
    Then these requests get these responses:
      | request                                 | response                       |
      | method: PATCH                           | code: 200                      |+
      | path: /users/<own>                      |                                |
      | payload:                                |                                |
      |   emails:                               |                                |
      |     update:                             |                                |
      |       - id: <sso-proven>                |                                |
      |         primary: true                   |                                |
      | method: PATCH                           | code: 200                      |+
      | path: /users/<own>                      |                                |
      | payload:                                |                                |
      |   emails:                               |                                |
      |     update:                             |                                |
      |       - id: <mailed>                    |                                |
      |         primary: true                   |                                |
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
      |         primary: true                   |         is not verified.       |

  Scenario: removing the last login proving the primary flags a proved one (238.1 A)
    Given the rows of directus_users:
      | id    | password                                                              |
      | <own> | $argon2id$v=19$m=1024,p=1,t=1$BcPsdrIsNpFpkpLtDh95FA$PyzvmEPs65/hmc0s |
    And the rows of directus_user_emails:
      | id     | user  | address                | primary | date_created |
      | <work> | <own> | work-<run>@example.com | true    | 2026-01-01   |
      | <home> | <own> | home-<run>@example.com | false   | 2026-01-02   |
    And the rows of directus_user_identities:
      | id     | user  | kind      | value                  | email  |
      | <sso>  | <own> | saml      | subject-<run>          | <work> |
      | <link> | <own> | mail-link | home-<run>@example.com | <home> |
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
      |     - emails.primary             |           work-<run>@example.com             |
      |   deep:                          |         primary: false                       |
      |     emails:                      |       - address: >-                          |
      |       _sort: date_created        |           home-<run>@example.com             |
      |                                  |         primary: true                        |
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
      | id     | user  | address                | primary | date_created |
      | <work> | <own> | work-<run>@example.com | true    | 2026-01-01   |
      | <home> | <own> | home-<run>@example.com | false   | 2026-01-02   |
    And the rows of directus_user_identities:
      | id     | user  | kind      | value                  | email  |
      | <sso>  | <own> | saml      | subject-<run>          | <work> |
      | <link> | <own> | mail-link | home-<run>@example.com | <home> |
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
      |     - emails.primary      |           work-<run>@example.com             |
      |   deep:                   |         primary: false                       |
      |     emails:               |       - address: >-                          |
      |       _sort: date_created |           home-<run>@example.com             |
      |                           |         primary: true                        |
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
      | id     | user  | address                | primary | date_created |
      | <work> | <own> | work-<run>@example.com | true    | 2026-01-01   |
      | <home> | <own> | home-<run>@example.com | false   | 2026-01-02   |
    And the rows of directus_user_identities:
      | id     | user  | kind      | value                  | email  |
      | <link> | <own> | mail-link | work-<run>@example.com | <work> |
      | <sso>  | <own> | saml      | subject-<run>          | <home> |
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
      | id      | user  | address                 | primary | date_created |
      | <work>  | <own> | work-<run>@example.com  | true    | 2026-01-01   |
      | <home>  | <own> | home-<run>@example.com  | false   | 2026-01-02   |
      | <third> | <own> | third-<run>@example.com | false   | 2026-01-03   |
    And the rows of directus_user_identities:
      | id       | user  | kind      | value                   | email   |
      | <sso>    | <own> | saml      | subject-<run>           | <work>  |
      | <github> | <own> | github    | octocat-<run>           | <home>  |
      | <link>   | <own> | mail-link | third-<run>@example.com | <third> |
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
      |     - emails.primary      |           work-<run>@example.com             |
      |   deep:                   |         primary: false                       |
      |     emails:               |       - address: >-                          |
      |       _sort: date_created |           home-<run>@example.com             |
      |                           |         primary: false                       |
      |                           |       - address: >-                          |
      |                           |           third-<run>@example.com            |
      |                           |         primary: true                        |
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

  Scenario: with no other proved address the primary stays, told in the saved language
    Given the rows of directus_users:
      | id    | password                                                              |
      | <own> | $argon2id$v=19$m=1024,p=1,t=1$BcPsdrIsNpFpkpLtDh95FA$PyzvmEPs65/hmc0s |
    And the rows of directus_user_emails:
      | id     | user  | address                | primary | date_created |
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
      |     - emails.primary             |           work-<run>@example.com            |
      |   deep:                          |         primary: true                       |
      |     emails:                      |       - address: >-                         |
      |       _sort: date_created        |           home-<run>@example.com            |
      |                                  |         primary: false                      |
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

  Scenario: an account saving no language is told in the language of its request
    Given the rows of directus_users:
      | id    | password                                                              |
      | <own> | $argon2id$v=19$m=1024,p=1,t=1$BcPsdrIsNpFpkpLtDh95FA$PyzvmEPs65/hmc0s |
    And the rows of directus_user_emails:
      | id     | user  | address                | primary | date_created |
      | <work> | <own> | work-<run>@example.com | true    | 2026-01-01   |
      | <home> | <own> | home-<run>@example.com | false   | 2026-01-02   |
    And the rows of directus_user_identities:
      | id     | user  | kind      | value                  | email  |
      | <sso>  | <own> | saml      | subject-<run>          | <work> |
      | <link> | <own> | mail-link | home-<run>@example.com | <home> |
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
      |     - emails.primary             |           work-<run>@example.com           |
      |   deep:                          |         primary: false                     |
      |     emails:                      |       - address: >-                        |
      |       _sort: date_created        |           home-<run>@example.com           |
      |                                  |         primary: true                      |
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
