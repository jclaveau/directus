Feature: An address goes to the one who proves its mailbox

  - Someone signed up with an address that is not theirs: it stays unverified,
    and its owner takes it back from a mail, to a new account or to one they
    hold already. The account that loses it keeps everything else.
  - `/auth-events` keeps the take back: an admin finds the account an address left
    by `from_user` (rule 187 A), then adds it an address of its user's (186).
  - `!jwt` signs its claims with the instance's secret, as Directus signs the
    token it mails. The `hash` `570182ad` is the one of `first-password`, whose
    argon2 hash the Given rows hold.
  - Public registration is a setting every user shares: the feature puts the
    registration settings back as it found them once its scenarios ran.
  - A request authenticates as the admin. `<run>` stands for a value unique to
    the scenario. A response cell states the keys it checks.

  Scenario: the reset mail of an unverified address opens a new account (187 A)
    Given these requests are sent:
      | request                                  | response  |
      | method: PATCH                            | code: 200 |+
      | path: /settings                          |           |
      | payload:                                 |           |
      |   public_registration: true              |           |
      |   public_registration_email_filter: null |           |
    And the rows of directus_users:
      | id    | password                                                              |
      | <old> | $argon2id$v=19$m=1024,p=1,t=1$BcPsdrIsNpFpkpLtDh95FA$PyzvmEPs65/hmc0s |
    And the rows of directus_user_emails:
      | id     | user  | address                | contact |
      | <held> | <old> | held-<run>@example.com | true    |
    Then these requests get these responses:
      | request                              | response                               |
      | method: POST                         | code: 204                              |+
      | path: /auth/password/request         |                                        |
      | payload:                             |                                        |
      |   email: held-<run>@example.com      |                                        |
      | method: POST                         | code: 400                              |+
      | path: /users/register/proven-address | body:                                  |
      | payload:                             |   errors:                              |
      |   proof: !jwt                        |     - message: >-                      |
      |     address: held-<run>@example.com  |         Invalid payload. A new account |
      |     providers: [email]               |         without an external provider   |
      |     canRegister: true                |         needs a "password".            |
      |     scope: address-proof             |                                        |
      | method: POST                         | code: 200                              |+
      | path: /users/register/proven-address |                                        |
      | payload:                             |                                        |
      |   proof: !jwt                        |                                        |
      |     address: held-<run>@example.com  |                                        |
      |     providers: [email]               |                                        |
      |     canRegister: true                |                                        |
      |     scope: address-proof             |                                        |
      |   password: owner-password           |                                        |
      | method: POST                         | code: 401                              |+
      | path: /auth/login/email              |                                        |
      | payload:                             |                                        |
      |   email: held-<run>@example.com      |                                        |
      |   password: first-password           |                                        |
      | method: POST                         | code: 200                              |+
      | path: /auth/login/email              |                                        |
      | payload:                             |                                        |
      |   email: held-<run>@example.com      |                                        |
      |   password: owner-password           |                                        |
      | method: GET                          | code: 200                              |+
      | path: /users/<old>                   | body:                                  |
      | query:                               |   data:                                |
      |   fields:                            |     emails: []                         |
      |     - emails.address                 |                                        |
      |     - emails.identities.kind         |                                        |
      |   deep[emails][_sort]: address       |                                        |
      | method: GET                          | code: 200                              |+
      | path: /auth-events                   | body:                                  |
      | query:                               |   data:                                |
      |   fields:                            |     - event: address_register          |
      |     - event                          |       from_user: null                  |
      |     - from_user                      |     - event: address_take_back         |
      |   sort: id                           |       from_user: >-                    |
      |   filter[address][_eq]: >-           |         <old>                          |
      |     held-<run>@example.com           |                                        |
      | method: GET                          | code: 200                              |+
      | path: /notifications                 | body:                                  |
      | query:                               |   data:                                |
      |   fields: subject                    |     - subject: >-                      |
      |   filter[recipient][_eq]: <old>      |         held-<run>@example.com         |
      |                                      |         left your account              |
      | method: POST                         | code: 204                              |+
      | path: /users/<old>/emails            |                                        |
      | payload:                             |                                        |
      |   address: new-<run>@example.com     |                                        |
      | method: POST                         | code: 204                              |+
      | path: /users/emails/verify           |                                        |
      | payload:                             |                                        |
      |   token: !jwt                        |                                        |
      |     user: <old>                      |                                        |
      |     address: new-<run>@example.com   |                                        |
      |     flow: add                        |                                        |
      |     scope: email-verification        |                                        |
      |     iat: 4102444800                  |                                        |
      |   password: first-password           |                                        |
      | method: POST                         | code: 200                              |+
      | path: /auth/login/email              |                                        |
      | payload:                             |                                        |
      |   email: new-<run>@example.com       |                                        |
      |   password: first-password           |                                        |
    And these mails were sent:
      | to                     | mail                               |
      | held-<run>@example.com | subject: Password Reset Request    |
      | new-<run>@example.com  | subject: Verify your email address |

  Scenario: the reset of an unverified secondary address offers a new account only (310 A)
    Given these requests are sent:
      | request                                  | response  |
      | method: PATCH                            | code: 200 |+
      | path: /settings                          |           |
      | payload:                                 |           |
      |   public_registration: true              |           |
      |   public_registration_email_filter: null |           |
    And the rows of directus_users:
      | id    | password                                                              |
      | <old> | $argon2id$v=19$m=1024,p=1,t=1$BcPsdrIsNpFpkpLtDh95FA$PyzvmEPs65/hmc0s |
    And the rows of directus_user_emails:
      | id         | user  | address                | contact |
      | <old-mail> | <old> | old-<run>@example.com  | true    |
      | <held>     | <old> | held-<run>@example.com | false   |
    Then these requests get these responses:
      | request                         | response  |
      | method: POST                    | code: 204 |+
      | path: /auth/password/request    |           |
      | payload:                        |           |
      |   email: held-<run>@example.com |           |
    And these mails were sent:
      | to                     | mail                                  |
      | held-<run>@example.com | subject: Open a new account           |+
      |                        | link: /mail-link-pages/reset-password |
      | old-<run>@example.com  | subject: Password Reset Request       |+
      |                        | link: /mail-link-pages/reset-password |

  Scenario: an unverified address resets no account another login opens (173.3 A)
    Given these requests are sent:
      | request                                  | response  |
      | method: PATCH                            | code: 200 |+
      | path: /settings                          |           |
      | payload:                                 |           |
      |   public_registration: true              |           |
      |   public_registration_email_filter: null |           |
    And the rows of directus_users:
      | id    | password                                                              |
      | <old> | $argon2id$v=19$m=1024,p=1,t=1$BcPsdrIsNpFpkpLtDh95FA$PyzvmEPs65/hmc0s |
    And the rows of directus_user_emails:
      | id     | user  | address                | contact |
      | <held> | <old> | held-<run>@example.com | true    |
    And the rows of directus_user_identities:
      | id     | user  | kind | value         |
      | <saml> | <old> | saml | subject-<run> |
    Then these requests get these responses:
      | request                           | response                             |
      | method: POST                      | code: 204                            |+
      | path: /auth/password/request      |                                      |
      | payload:                          |                                      |
      |   email: held-<run>@example.com   |                                      |
      | method: POST                      | code: 409                            |+
      | path: /auth/password/reset        | body:                                |
      | payload:                          |   errors:                            |
      |   token: !jwt                     |     - message: >-                    |
      |     email: held-<run>@example.com |         This account also opens with |
      |     scope: password-reset         |         Saml. Log in with it to      |
      |     hash: 570182ad                |         confirm the account is       |
      |   password: reset-password        |         yours, or open a new         |
      |                                   |         account with                 |
      |                                   |         "held-<run>@example.com".    |
      |                                   |       extensions:                    |
      |                                   |         code: >-                     |
      |                                   |           ADDRESS_ON_OTHER_ACCOUNT   |
      |                                   |         providers:                   |
      |                                   |           - saml                     |
      | method: POST                      | code: 401                            |+
      | path: /auth/login/email           |                                      |
      | payload:                          |                                      |
      |   email: held-<run>@example.com   |                                      |
      |   password: reset-password        |                                      |
      | method: POST                      | code: 200                            |+
      | path: /auth/login/email           |                                      |
      | payload:                          |                                      |
      |   email: held-<run>@example.com   |                                      |
      |   password: first-password        |                                      |
    And these mails were sent:
      | to                     | mail                            |
      | held-<run>@example.com | subject: Password Reset Request |

  Scenario: an account takes the address it proved from one that never did
    Given the rows of directus_users:
      | id    | password                                                              |
      | <old> | $argon2id$v=19$m=1024,p=1,t=1$BcPsdrIsNpFpkpLtDh95FA$PyzvmEPs65/hmc0s |
      | <own> | $argon2id$v=19$m=1024,p=1,t=1$BcPsdrIsNpFpkpLtDh95FA$PyzvmEPs65/hmc0s |
    And the rows of directus_user_emails:
      | id         | user  | address                | contact |
      | <held>     | <old> | held-<run>@example.com | true    |
      | <own-mail> | <own> | own-<run>@example.com  | true    |
    And the rows of directus_user_identities:
      | id          | user  | kind      | value      | email      |
      | <own-proof> | <own> | mail-link | <own-mail> | <own-mail> |
    Then these requests get these responses:
      | request                                 | response                             |
      | method: POST                            | code: 200                            |+
      | path: /auth/login/email                 |                                      |
      | payload:                                |                                      |
      |   email: own-<run>@example.com          |                                      |
      |   password: first-password              |                                      |
      |   mode: session                         |                                      |
      | remember_session: own-session           |                                      |
      | as: <own-session>                       | code: 409                            |+
      | method: POST                            | body:                                |
      | path: /users/emails/verify              |   errors:                            |
      | payload:                                |     - message: >-                    |
      |   token: !jwt                           |         "held-<run>@example.com"     |
      |     user: <own>                         |         is on another account. Log   |
      |     address: held-<run>@example.com     |         in to it.                    |
      |     flow: add                           |       extensions:                    |
      |     scope: email-verification           |         code: >-                     |
      |     iat: 4102444800                     |           ADDRESS_ON_OTHER_ACCOUNT   |
      |                                         |         providers:                   |
      |                                         |           - email                    |
      | method: POST                            | code: 403                            |+
      | path: >-                                | body:                                |
      |   /users/me/emails/take-back-unverified |   errors:                            |
      | payload:                                |     - message: >-                    |
      |   proof: !jwt                           |         Another account asked to add |
      |     address: held-<run>@example.com     |         "held-<run>@example.com"     |
      |     providers: [email]                  |                                      |
      |     takeBackTo: <own>                   |                                      |
      |     canRegister: false                  |                                      |
      |     scope: address-proof                |                                      |
      | as: <own-session>                       | code: 403                            |+
      | method: POST                            | body:                                |
      | path: >-                                |   errors:                            |
      |   /users/me/emails/take-back-unverified |     - message: >-                    |
      | payload:                                |         Confirm it is you again      |
      |   proof: !jwt                           |         first.                       |
      |     address: held-<run>@example.com     |                                      |
      |     providers: [email]                  |                                      |
      |     takeBackTo: <own>                   |                                      |
      |     canRegister: false                  |                                      |
      |     scope: address-proof                |                                      |
      | as: <own-session>                       | code: 204                            |+
      | method: POST                            |                                      |
      | path: /auth/reauthenticate              |                                      |
      | payload:                                |                                      |
      |   password: first-password              |                                      |
      | as: <own-session>                       | code: 204                            |+
      | method: POST                            |                                      |
      | path: >-                                |                                      |
      |   /users/me/emails/take-back-unverified |                                      |
      | payload:                                |                                      |
      |   proof: !jwt                           |                                      |
      |     address: held-<run>@example.com     |                                      |
      |     providers: [email]                  |                                      |
      |     takeBackTo: <own>                   |                                      |
      |     canRegister: false                  |                                      |
      |     scope: address-proof                |                                      |
      | method: GET                             | code: 200                            |+
      | path: /users/<own>                      | body:                                |
      | query:                                  |   data:                              |
      |   fields:                               |     emails:                          |
      |     - emails.address                    |       - address: >-                  |
      |     - emails.identities.kind            |           held-<run>@example.com     |
      |   deep[emails][_sort]: address          |         identities:                  |
      |                                         |           - kind: mail-link          |
      |                                         |       - address: >-                  |
      |                                         |           own-<run>@example.com      |
      |                                         |         identities:                  |
      |                                         |           - kind: mail-link          |
      | method: GET                             | code: 200                            |+
      | path: /users/<old>                      | body:                                |
      | query:                                  |   data:                              |
      |   fields:                               |     emails: []                       |
      |     - emails.address                    |                                      |
      |     - emails.identities.kind            |                                      |
      |   deep[emails][_sort]: address          |                                      |
      | method: GET                             | code: 200                            |+
      | path: /auth-events                      | body:                                |
      | query:                                  |   data:                              |
      |   fields:                               |     - event: address_claim           |
      |     - event                             |       from_user: >-                  |
      |     - from_user                         |         <old>                        |
      |   sort: id                              |     - event: address_take_back       |
      |   filter[address][_eq]: >-              |       from_user: >-                  |
      |     held-<run>@example.com              |         <old>                        |
      |                                         |     - event: address_add             |
      |                                         |       from_user: null                |
      | method: GET                             | code: 200                            |+
      | path: /notifications                    | body:                                |
      | query:                                  |   data:                              |
      |   fields: subject                       |     - subject: >-                    |
      |   filter[recipient][_eq]: <old>         |         held-<run>@example.com       |
      |                                         |         left your account            |

  # 193 A: the password proved the account, and no session is left to take
  # the address back, so the link takes it back
  Scenario: a link opened logged out takes the address it proved back
    Given the rows of directus_users:
      | id    | password                                                              |
      | <old> | $argon2id$v=19$m=1024,p=1,t=1$BcPsdrIsNpFpkpLtDh95FA$PyzvmEPs65/hmc0s |
      | <own> | $argon2id$v=19$m=1024,p=1,t=1$BcPsdrIsNpFpkpLtDh95FA$PyzvmEPs65/hmc0s |
    And the rows of directus_user_emails:
      | id         | user  | address                | contact |
      | <held>     | <old> | held-<run>@example.com | true    |
      | <own-mail> | <own> | own-<run>@example.com  | true    |
    And the rows of directus_user_identities:
      | id          | user  | kind      | value      | email      |
      | <own-proof> | <own> | mail-link | <own-mail> | <own-mail> |
    Then these requests get these responses:
      | request                                 | response                             |
      | as: public                              | code: 204                            |+
      | method: POST                            |                                      |
      | path: /users/emails/verify              |                                      |
      | payload:                                |                                      |
      |   token: !jwt                           |                                      |
      |     user: <own>                         |                                      |
      |     address: held-<run>@example.com     |                                      |
      |     flow: add                           |                                      |
      |     scope: email-verification           |                                      |
      |     iat: 4102444800                     |                                      |
      |   password: first-password              |                                      |
      | method: GET                             | code: 200                            |+
      | path: /users/<own>                      | body:                                |
      | query:                                  |   data:                              |
      |   fields:                               |     emails:                          |
      |     - emails.address                    |       - address: >-                  |
      |     - emails.identities.kind            |           held-<run>@example.com     |
      |   deep[emails][_sort]: address          |         identities:                  |
      |                                         |           - kind: mail-link          |
      |                                         |       - address: >-                  |
      |                                         |           own-<run>@example.com      |
      |                                         |         identities:                  |
      |                                         |           - kind: mail-link          |
      | method: GET                             | code: 200                            |+
      | path: /users/<old>                      | body:                                |
      | query:                                  |   data:                              |
      |   fields:                               |     emails: []                       |
      |     - emails.address                    |                                      |
      |     - emails.identities.kind            |                                      |
      |   deep[emails][_sort]: address          |                                      |
      | method: GET                             | code: 200                            |+
      | path: /auth-events                      | body:                                |
      | query:                                  |   data:                              |
      |   fields:                               |     - event: address_take_back       |
      |     - event                             |       from_user: >-                  |
      |     - from_user                         |         <old>                        |
      |     - to_user                           |       to_user: <own>                 |
      |   sort: id                              |     - event: address_add             |
      |   filter[address][_eq]: >-              |       from_user: null                |
      |     held-<run>@example.com              |       to_user: <own>                 |

  Scenario: TFA on the account losing an address keeps no owner from it (332 A)
    # The account left with an unverified address still has a contact one
    Given the rows of directus_users:
      | id    | password                                                              |
      | <own> | $argon2id$v=19$m=1024,p=1,t=1$BcPsdrIsNpFpkpLtDh95FA$PyzvmEPs65/hmc0s |
    And the rows of directus_users:
      | id    | tfa_secret       |
      | <old> | JBSWY3DPEHPK3PXP |
    And the rows of directus_user_emails:
      | id         | user  | address                | contact |
      | <held>     | <old> | held-<run>@example.com | true    |
      | <next>     | <old> | next-<run>@example.com | false   |
      | <own-mail> | <own> | own-<run>@example.com  | true    |
    And the rows of directus_user_identities:
      | id          | user  | kind      | value      | email      |
      | <own-proof> | <own> | mail-link | <own-mail> | <own-mail> |
    Then these requests get these responses:
      | request                             | response                                |
      | as: public                          | code: 204                               |+
      | method: POST                        |                                         |
      | path: /users/emails/verify          |                                         |
      | payload:                            |                                         |
      |   token: !jwt                       |                                         |
      |     user: <own>                     |                                         |
      |     address: held-<run>@example.com |                                         |
      |     flow: add                       |                                         |
      |     scope: email-verification       |                                         |
      |     iat: 4102444800                 |                                         |
      |   password: first-password          |                                         |
      | method: GET                         | code: 200                               |+
      | path: /users/<own>                  | body:                                   |
      | query:                              |   data:                                 |
      |   fields: emails.address            |     emails:                             |
      |   deep[emails][_sort]: address      |       - address: held-<run>@example.com |
      |                                     |       - address: own-<run>@example.com  |
      | method: GET                         | code: 200                               |+
      | path: /users/<old>                  | body:                                   |
      | query:                              |   data:                                 |
      |   fields:                           |     emails:                             |
      |     - emails.address                |       - address: next-<run>@example.com |
      |     - emails.contact                |         contact: true                   |

  Scenario: a proof opens no new account once registration closed, or the address is held
    Given these requests are sent:
      | request                                  | response  |
      | method: PATCH                            | code: 200 |+
      | path: /settings                          |           |
      | payload:                                 |           |
      |   public_registration: true              |           |
      |   public_registration_email_filter: null |           |
    And the rows of directus_users:
      | id    |
      | <bob> |
    And the rows of directus_user_emails:
      | id     | user  | address                | contact |
      | <held> | <bob> | held-<run>@example.com | true    |
    And the rows of directus_user_identities:
      | id        | user  | kind      | value  | email  |
      | <clicked> | <bob> | mail-link | <held> | <held> |
    Then these requests get these responses:
      | request                              | response                           |
      | as: public                           | code: 403                          |+
      | method: POST                         | body:                              |
      | path: /users/register/proven-address |   errors:                          |
      | payload:                             |     - message: Invalid payload     |
      |   proof: !jwt                        |                                    |
      |     address: new-<run>@example.com   |                                    |
      |     providers: [email]               |                                    |
      |     canRegister: false               |                                    |
      |     scope: address-proof             |                                    |
      |   password: owner-password           |                                    |
      | as: public                           | code: 403                          |+
      | method: POST                         | body:                              |
      | path: /users/register/proven-address |   errors:                          |
      | payload:                             |     - message: >-                  |
      |   proof: !jwt                        |         Not an address proof token |
      |     user: <bob>                      |                                    |
      |     address: held-<run>@example.com  |                                    |
      |     scope: email-verification        |                                    |
      |   password: owner-password           |                                    |
      | as: public                           | code: 409                          |+
      | method: POST                         | body:                              |
      | path: /users/register/proven-address |   errors:                          |
      | payload:                             |     - message: >-                  |
      |   proof: !jwt                        |         Another account uses       |
      |     address: held-<run>@example.com  |         "held-<run>@example.com".  |
      |     providers: [email]               |                                    |
      |     canRegister: true                |                                    |
      |     scope: address-proof             |                                    |
      |   password: owner-password           |                                    |
      | method: GET                          | code: 200                          |+
      | path: /users/<bob>                   | body:                              |
      | query:                               |   data:                            |
      |   fields:                            |     emails:                        |
      |     - emails.address                 |       - address: >-                |
      |     - emails.identities.id           |           held-<run>@example.com   |
      |                                      |         identities:                |
      |                                      |           - id: <clicked>          |

  Scenario: the owner of the account holding a proven address logs in to keep it there
    Given the rows of directus_users:
      | id          | status    | password                                      |
      | <bob>       | active    | $argon2id$v=19$m=8,p=1,t=1$c2FsdC1hZGE$SfMMLg |
      | <suspended> | suspended | $argon2id$v=19$m=8,p=1,t=1$c2FsdC1hZGE$SfMMLg |
      | <empty>     | active    | null                                          |
    And the rows of directus_user_emails:
      | id               | user        | address                  | contact |
      | <held>           | <bob>       | held-<run>@example.com   | true    |
      | <second>         | <bob>       | second-<run>@example.com | false   |
      | <suspended-mail> | <suspended> | barred-<run>@example.com | true    |
      | <empty-mail>     | <empty>     | empty-<run>@example.com  | true    |
    Then these requests get these responses:
      | request                               | response                               |
      | as: public                            | code: 400                              |+
      | method: POST                          | body:                                  |
      | path: /users/emails/verify-proven     |   errors:                              |
      | payload:                              |     - message: >-                      |
      |   proof: !jwt                         |         Invalid payload. No account    |
      |     address: gone-<run>@example.com   |         holds "gone-<run>@example.com" |
      |     providers: [email]                |         any more.                      |
      |     scope: address-proof              |                                        |
      |   password: first-password            |                                        |
      | as: public                            | code: 403                              |+
      | method: POST                          | body:                                  |
      | path: /users/emails/verify-proven     |   errors:                              |
      | payload:                              |     - message: >-                      |
      |   proof: !jwt                         |         Log in to the account first.   |
      |     address: empty-<run>@example.com  |                                        |
      |     providers: []                     |                                        |
      |     scope: address-proof              |                                        |
      | as: public                            | code: 401                              |+
      | method: POST                          | body:                                  |
      | path: /users/emails/verify-proven     |   errors:                              |
      | payload:                              |     - message: >-                      |
      |   proof: !jwt                         |         Invalid user credentials.      |
      |     address: barred-<run>@example.com |                                        |
      |     providers: [email]                |                                        |
      |     scope: address-proof              |                                        |
      |   password: first-password            |                                        |
      | as: public                            | code: 200                              |+
      | method: POST                          |                                        |
      | path: /auth/login/email               |                                        |
      | payload:                              |                                        |
      |   email: held-<run>@example.com       |                                        |
      |   password: first-password            |                                        |
      |   mode: session                       |                                        |
      | remember_session: bob-session         |                                        |
      | as: <bob-session>                     | code: 403                              |+
      | method: POST                          | body:                                  |
      | path: /users/emails/verify-proven     |   errors:                              |
      | payload:                              |     - message: >-                      |
      |   proof: !jwt                         |         Confirm it is you again first. |
      |     address: held-<run>@example.com   |                                        |
      |     providers: [email]                |                                        |
      |     scope: address-proof              |                                        |
      | as: <bob-session>                     | code: 401                              |+
      | method: POST                          | body:                                  |
      | path: /users/emails/verify-proven     |   errors:                              |
      | payload:                              |     - message: >-                      |
      |   proof: !jwt                         |         Invalid user credentials.      |
      |     address: held-<run>@example.com   |                                        |
      |     providers: [email]                |                                        |
      |     scope: address-proof              |                                        |
      |   password: wrong-password            |                                        |
      | method: GET                           | code: 200                              |+
      | path: /users/<bob>                    | body:                                  |
      | query:                                |   data:                                |
      |   fields: identities.id               |     identities: []                     |
      | as: <bob-session>                     | code: 204                              |+
      | method: POST                          |                                        |
      | path: /users/emails/verify-proven     |                                        |
      | payload:                              |                                        |
      |   proof: !jwt                         |                                        |
      |     address: held-<run>@example.com   |                                        |
      |     providers: [email]                |                                        |
      |     scope: address-proof              |                                        |
      |   password: first-password            |                                        |
      | as: <bob-session>                     | code: 204                              |+
      | method: POST                          |                                        |
      | path: /auth/reauthenticate            |                                        |
      | payload:                              |                                        |
      |   password: first-password            |                                        |
      | as: <bob-session>                     | code: 204                              |+
      | method: POST                          |                                        |
      | path: /users/emails/verify-proven     |                                        |
      | payload:                              |                                        |
      |   proof: !jwt                         |                                        |
      |     address: second-<run>@example.com |                                        |
      |     providers: [email]                |                                        |
      |     scope: address-proof              |                                        |
      | method: GET                           | code: 200                              |+
      | path: /users/<bob>                    | body:                                  |
      | query:                                |   data:                                |
      |   fields:                             |     emails:                            |
      |     - emails.address                  |       - address: >-                    |
      |     - emails.identities.kind          |           held-<run>@example.com       |
      |     - emails.identities.value         |         identities:                    |
      |   deep:                               |           - kind: mail-link            |
      |     emails:                           |             value: <held>              |
      |       _sort: address                  |       - address: >-                    |
      |                                       |           second-<run>@example.com     |
      |                                       |         identities:                    |
      |                                       |           - kind: mail-link            |
      |                                       |             value: <second>            |

  Scenario: a sign-up link verifies only the address its account still holds
    Given the rows of directus_users:
      | id    | status     | password                                      |
      | <ada> | unverified | $argon2id$v=19$m=8,p=1,t=1$c2FsdC1hZGE$SfMMLg |
      | <bob> | active     | $argon2id$v=19$m=8,p=1,t=1$c2FsdC1hZGE$SfMMLg |
    And the rows of directus_user_emails:
      | id     | user  | address                | contact |
      | <held> | <bob> | held-<run>@example.com | true    |
    Then these requests get these responses:
      | request                             | response                              |
      | as: public                          | code: 409                             |+
      | method: POST                        | body:                                 |
      | path: /users/emails/verify          |   errors:                             |
      | payload:                            |     - message: >-                     |
      |   token: !jwt                       |         Another account uses          |
      |     user: <ada>                     |         "held-<run>@example.com". Log |
      |     address: held-<run>@example.com |         in to it with a password.     |
      |     flow: sign-up                   |                                       |
      |     scope: email-verification       |                                       |
      |     iat: 4102444800                 |                                       |
      |   password: first-password          |                                       |
      | as: public                          | code: 400                             |+
      | method: POST                        | body:                                 |
      | path: /users/emails/verify          |   errors:                             |
      | payload:                            |     - message: >-                     |
      |   token: !jwt                       |         Invalid payload. Invalid      |
      |     user: <ada>                     |         verification code.            |
      |     address: gone-<run>@example.com |                                       |
      |     flow: sign-up                   |                                       |
      |     scope: email-verification       |                                       |
      |     iat: 4102444800                 |                                       |
      |   password: first-password          |                                       |
      | method: GET                         | code: 200                             |+
      | path: /users/<ada>                  | body:                                 |
      | query:                              |   data:                               |
      |   fields: status,emails.address     |     status: unverified                |
      |                                     |     emails: []                        |
      | method: GET                         | code: 200                             |+
      | path: /users/<bob>                  | body:                                 |
      | query:                              |   data:                               |
      |   fields: emails.identities.id      |     emails:                           |
      |                                     |       - identities: []                |

  Scenario: a take back leaves an address verified since, and takes one left since
    Given the rows of directus_users:
      | id    | password                                      |
      | <ada> | $argon2id$v=19$m=8,p=1,t=1$c2FsdC1hZGE$SfMMLg |
      | <bob> | null                                          |
    And the rows of directus_user_emails:
      | id         | user  | address                | contact |
      | <ada-mail> | <ada> | ada-<run>@example.com  | true    |
      | <held>     | <bob> | held-<run>@example.com | true    |
    And the rows of directus_user_identities:
      | id        | user  | kind      | value  | email  |
      | <clicked> | <bob> | mail-link | <held> | <held> |
    Then these requests get these responses:
      | request                                     | response                          |
      | as: public                                  | code: 200                         |+
      | method: POST                                |                                   |
      | path: /auth/login/email                     |                                   |
      | payload:                                    |                                   |
      |   email: ada-<run>@example.com              |                                   |
      |   password: first-password                  |                                   |
      |   mode: session                             |                                   |
      | remember_session: ada-session               |                                   |
      | as: <ada-session>                           | code: 204                         |+
      | method: POST                                |                                   |
      | path: /auth/reauthenticate                  |                                   |
      | payload:                                    |                                   |
      |   password: first-password                  |                                   |
      | as: <ada-session>                           | code: 409                         |+
      | method: POST                                | body:                             |
      | path: /users/me/emails/take-back-unverified |   errors:                         |
      | payload:                                    |     - message: >-                 |
      |   proof: !jwt                               |         Another account uses      |
      |     address: held-<run>@example.com         |         "held-<run>@example.com". |
      |     providers: []                           |                                   |
      |     takeBackTo: <ada>                       |                                   |
      |     scope: address-proof                    |                                   |
      | as: <ada-session>                           | code: 204                         |+
      | method: POST                                |                                   |
      | path: /users/me/emails/take-back-unverified |                                   |
      | payload:                                    |                                   |
      |   proof: !jwt                               |                                   |
      |     address: left-<run>@example.com         |                                   |
      |     providers: []                           |                                   |
      |     takeBackTo: <ada>                       |                                   |
      |     scope: address-proof                    |                                   |
      | method: GET                                 | code: 200                         |+
      | path: /users/<ada>                          | body:                             |
      | query:                                      |   data:                           |
      |   fields:                                   |     emails:                       |
      |     - emails.address                        |       - address: >-               |
      |     - emails.identities.kind                |           ada-<run>@example.com   |
      |   deep:                                     |         identities: []            |
      |     emails:                                 |       - address: >-               |
      |       _sort: address                        |           left-<run>@example.com  |
      |                                             |         identities:               |
      |                                             |           - kind: mail-link       |
      | method: GET                                 | code: 200                         |+
      | path: /auth-events                          | body:                             |
      | query:                                      |   data:                           |
      |   fields: event,from_user                   |     - event: address_add          |
      |   filter[to_user][_eq]: <ada>               |       from_user: null             |
      |   sort: id                                  |                                   |
      | as: public                                  | code: 401                         |+
      | method: POST                                | body:                             |
      | path: /users/me/emails/take-back-unverified |   errors:                         |
      | payload:                                    |     - message: >-                 |
      |   proof: any                                |         Invalid user credentials. |

  Scenario: an address taken back from an account in French is told in French
    Given the rows of directus_users:
      | id    | language | password                                      |
      | <ada> | null     | $argon2id$v=19$m=8,p=1,t=1$c2FsdC1hZGE$SfMMLg |
      | <bob> | fr-FR    | null                                          |
    And the rows of directus_user_emails:
      | id         | user  | address                | contact | date_created |
      | <ada-mail> | <ada> | ada-<run>@example.com  | true    | 2026-01-01   |
      | <bob-mail> | <bob> | bob-<run>@example.com  | true    | 2026-01-01   |
      | <held>     | <bob> | held-<run>@example.com | false   | 2026-01-02   |
    Then these requests get these responses:
      | request                             | response                             |
      | as: public                          | code: 204                            |+
      | method: POST                        |                                      |
      | path: /users/emails/verify          |                                      |
      | payload:                            |                                      |
      |   token: !jwt                       |                                      |
      |     user: <ada>                     |                                      |
      |     address: held-<run>@example.com |                                      |
      |     flow: add                       |                                      |
      |     scope: email-verification       |                                      |
      |     iat: 4102444800                 |                                      |
      |   password: first-password          |                                      |
      | method: GET                         | code: 200                            |+
      | path: /notifications                | body:                                |
      | query:                              |   data:                              |
      |   fields: subject,message           |     - subject: >-                    |
      |   filter[recipient][_eq]: <bob>     |         held-<run>@example.com       |
      |                                     |         a quitté votre compte        |
      |                                     |       message: >-                    |
      |                                     |         Le propriétaire de           |
      |                                     |         held-<run>@example.com a     |
      |                                     |         prouvé que cette adresse est |
      |                                     |         la sienne : elle est passée  |
      |                                     |         sur son compte. Le vôtre     |
      |                                     |         garde tout le reste.         |
      | method: GET                         | code: 200                            |+
      | path: /users/<bob>                  | body:                                |
      | query:                              |   data:                              |
      |   fields: emails.id,emails.contact  |     emails:                          |
      |                                     |       - id: <bob-mail>               |
      |                                     |         contact: true                |

  Scenario: a reset offers no account registration would refuse
    Given these requests are sent:
      | request                                  | response  |
      | method: PATCH                            | code: 200 |+
      | path: /settings                          |           |
      | payload:                                 |           |
      |   public_registration: true              |           |
      |   public_registration_email_filter:      |           |
      |     email:                               |           |
      |       _ends_with: "@allowed.example.com" |           |
    And the rows of directus_users:
      | id    |
      | <ada> |
      | <bob> |
    And the rows of directus_user_emails:
      | id         | user  | address               | contact |
      | <ada-mail> | <ada> | ada-<run>@example.com | true    |
      | <spare>    | <ada> | two-<run>@example.com | false   |
      | <bob-mail> | <bob> | bob-<run>@example.com | false   |
    Then these requests get these responses:
      | request                                                     | response  |
      | as: public                                                  | code: 204 |+
      | method: POST                                                |           |
      | path: /auth/password/request                                |           |
      | payload:                                                    |           |
      |   email: two-<run>@example.com                              |           |
      | # No contact address to mail, which the answer doesn't tell | code: 204 |+
      | as: public                                                  |           |
      | method: POST                                                |           |
      | path: /auth/password/request                                |           |
      | payload:                                                    |           |
      |   email: bob-<run>@example.com                              |           |
    And these mails were sent:
      | to                    | mail                            |
      | ada-<run>@example.com | subject: Password Reset Request |+
      |                       | newAccountLink: false           |

  Scenario: the reset of a verified address lists the logins it leaves open (327 B)
    Given the rows of directus_users:
      | id    |
      | <ada> |
    And the rows of directus_user_emails:
      | id         | user  | address               | contact |
      | <ada-mail> | <ada> | ada-<run>@example.com | true    |
      | <spare>    | <ada> | two-<run>@example.com | false   |
    And the rows of directus_user_identities:
      | id       | user  | kind      | value      | email      | date_created |
      | <proof>  | <ada> | mail-link | <ada-mail> | <ada-mail> | 2026-01-01   |
      | <first>  | <ada> | saml      | one-<run>  | <spare>    | 2026-01-02   |
      | <second> | <ada> | saml      | two-<run>  |            | 2026-01-03   |
      | <left>   | <ada> | unset     | off-<run>  |            | 2026-01-04   |
    Then these requests get these responses:
      | request                        | response  |
      | as: public                     | code: 204 |+
      | method: POST                   |           |
      | path: /auth/password/request   |           |
      | payload:                       |           |
      |   email: ada-<run>@example.com |           |
    And these mails were sent:
      | to                    | mail                                  |
      | ada-<run>@example.com | subject: Password Reset Request       |+
      |                       | link: /mail-link-pages/reset-password |
      |                       | otherLogins:                          |
      |                       |   - address: two-<run>@example.com    |
      |                       |   - provider: Saml                    |
      |                       |     address: two-<run>@example.com    |
      |                       |   - provider: Saml                    |

  Scenario: an administrator's removal of a proof is told in French
    Given the rows of directus_users:
      | id    | language |
      | <ada> | fr-FR    |
      | <bob> | fr-FR    |
    And the rows of directus_user_emails:
      | id         | user  | address               | contact | date_created |
      | <ada-mail> | <ada> | ada-<run>@example.com | true    | 2026-01-01   |
      | <bob-mail> | <bob> | bob-<run>@example.com | true    | 2026-01-01   |
      | <bob-next> | <bob> | two-<run>@example.com | false   | 2026-01-02   |
    And the rows of directus_user_identities:
      | id        | user  | kind      | value      | email      |
      | <clicked> | <ada> | mail-link | <ada-mail> | <ada-mail> |
      | <bob-one> | <bob> | mail-link | <bob-mail> | <bob-mail> |
      | <bob-two> | <bob> | mail-link | <bob-next> | <bob-next> |
    Then these requests get these responses:
      | request                               | response                       |
      | method: PATCH                         | code: 200                      |+
      | path: /users/<ada>                    |                                |
      | payload:                              |                                |
      |   identities:                         |                                |
      |     delete:                           |                                |
      |       - <clicked>                     |                                |
      | method: PATCH                         | code: 200                      |+
      | path: /users/<bob>                    |                                |
      | payload:                              |                                |
      |   identities:                         |                                |
      |     delete:                           |                                |
      |       - <bob-one>                     |                                |
      | method: GET                           | code: 200                      |+
      | path: /notifications                  | body:                          |
      | query:                                |   data:                        |
      |   fields: subject,message             |     - subject: >-              |
      |   filter[recipient][_in]: <ada>,<bob> |         ada-<run>@example.com  |
      |   sort: id                            |         n'est plus             |
      |                                       |         vérifiée               |
      |                                       |       message: >-              |
      |                                       |         Un                     |
      |                                       |         administrateur a       |
      |                                       |         retiré la              |
      |                                       |         vérification de        |
      |                                       |         ada-<run>@example.com. |
      |                                       |         Votre e-mail de        |
      |                                       |         contact ne             |
      |                                       |         reçoit plus de         |
      |                                       |         mail tant que          |
      |                                       |         vous ne vérifiez       |
      |                                       |         pas une de vos         |
      |                                       |         adresses.              |
      |                                       |     - subject: >-              |
      |                                       |         Votre e-mail de        |
      |                                       |         contact est            |
      |                                       |         désormais              |
      |                                       |         two-<run>@example.com  |
      |                                       |       message: >-              |
      |                                       |         Un                     |
      |                                       |         administrateur a       |
      |                                       |         retiré la              |
      |                                       |         vérification de        |
      |                                       |         bob-<run>@example.com. |
      |                                       |         Votre e-mail de        |
      |                                       |         contact devient        |
      |                                       |         two-<run>@example.com. |

  # 239.1 A
  Scenario: a take back by a login the account has moves that login to the address
    Given the rows of directus_users:
      | id    | password                                      |
      | <ada> | $argon2id$v=19$m=8,p=1,t=1$c2FsdC1hZGE$SfMMLg |
      | <bob> |                                               |
    And the rows of directus_user_emails:
      | id         | user  | address                | contact |
      | <ada-mail> | <ada> | ada-<run>@example.com  | true    |
      | <held>     | <bob> | held-<run>@example.com | true    |
    And the rows of directus_user_identities:
      | id     | user  | kind | value     | email      |
      | <saml> | <ada> | saml | one-<run> | <ada-mail> |
    Then these requests get these responses:
      | request                                     | response                         |
      | as: public                                  | code: 200                        |+
      | method: POST                                |                                  |
      | path: /auth/login/email                     |                                  |
      | payload:                                    |                                  |
      |   email: ada-<run>@example.com              |                                  |
      |   password: first-password                  |                                  |
      |   mode: session                             |                                  |
      | remember_session: ada-session               |                                  |
      | as: <ada-session>                           | code: 204                        |+
      | method: POST                                |                                  |
      | path: /auth/reauthenticate                  |                                  |
      | payload:                                    |                                  |
      |   password: first-password                  |                                  |
      | as: <ada-session>                           | code: 204                        |+
      | method: POST                                |                                  |
      | path: /users/me/emails/take-back-unverified |                                  |
      | payload:                                    |                                  |
      |   proof: !jwt                               |                                  |
      |     address: held-<run>@example.com         |                                  |
      |     identity:                               |                                  |
      |       kind: saml                            |                                  |
      |       value: one-<run>                      |                                  |
      |     providers: []                           |                                  |
      |     takeBackTo: <ada>                       |                                  |
      |     scope: address-proof                    |                                  |
      | method: GET                                 | code: 200                        |+
      | path: /users/<ada>                          | body:                            |
      | query:                                      |   data:                          |
      |   fields:                                   |     emails:                      |
      |     - emails.address                        |       - address: >-              |
      |     - emails.contact                        |           ada-<run>@example.com  |
      |     - emails.identities.kind                |         contact: false           |
      |   deep:                                     |         identities: []           |
      |     emails:                                 |       - address: >-              |
      |       _sort: address                        |           held-<run>@example.com |
      |                                             |         contact: true            |
      |                                             |         identities:              |
      |                                             |           - kind: saml           |
