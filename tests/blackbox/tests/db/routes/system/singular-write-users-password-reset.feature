Feature: A user requests a password reset and resets the password

  - The reset mail is sent without being awaited: `these mails were sent`
    polls the mailpit service the instances mail to.
  - `!jwt` signs its claims with the instance's secret, as Directus signs the
    token it mails. An account with no password holds a reset token whose
    `hash` is `33c587`, the hash Directus takes of a null password: the
    reset sets its first password (point 16 A).
    The Given of a reset that succeeds writes the argon2 hash of
    `first-password`, whose `hash` is `570182ad`.
  - `!totp <secret>` stands for the one-time password an authenticator app
    shows for that secret now.
  - A request authenticates as the admin, or with the token its `as` cell
    holds. `<run>` stands for a value unique to the scenario, and any other
    `<name>` for a uuid of its own. A response cell states the keys it checks.

  Scenario: a reset requested for an unknown user or a URL off the allow list
    Given the rows of directus_users:
      | id     | password                                                              |
      | <user> | $argon2id$v=19$m=1024,p=1,t=1$BcPsdrIsNpFpkpLtDh95FA$PyzvmEPs65/hmc0s |
    And the rows of directus_user_emails:
      | id        | user   | address                      | contact |
      | <address> | <user> | requesting-<run>@example.com | true    |
    And the rows of directus_user_identities:
      | id      | user   | kind      | value     | email     |
      | <proof> | <user> | mail-link | <address> | <address> |
    Then these requests get these responses:
      | request                               | response                               |
      | method: POST                          | code: 204                              |+
      | path: /auth/password/request          |                                        |
      | payload:                              |                                        |
      |   email: unknown-<run>@example.com    |                                        |
      | method: POST                          | code: 400                              |+
      | path: /auth/password/request          | body:                                  |
      | payload:                              |   errors:                              |
      |   email: requesting-<run>@example.com |     - message: >-                      |
      |   reset_url: >-                       |         Invalid payload. URL           |
      |     https://elsewhere.test/reset      |         "https://elsewhere.test/reset" |
      |                                       |         can't be used to reset         |
      |                                       |         passwords.                     |
      | method: POST                          | code: 204                              |+
      | path: /auth/password/request          |                                        |
      | payload:                              |                                        |
      |   email: requesting-<run>@example.com |                                        |
    And on postgres the requests ran these statements:
      | request | table                    | select | insert | update | delete |
      | 1       | directus_user_emails     | 1      | 0      | 0      | 0      |
      | 1       | directus_users           | 1      | 0      | 0      | 0      |
      | 2       | directus_users           | 1      | 0      | 0      | 0      |
      | 3       | directus_settings        | 2      | 0      | 0      | 0      |
      | 3       | directus_user_emails     | 2      | 0      | 0      | 0      |
      | 3       | directus_user_identities | 2      | 0      | 0      | 0      |
      | 3       | directus_users           | 2      | 0      | 0      | 0      |

  Scenario: a reset request mails its address
    Given the rows of directus_users:
      | id     | password                                                              |
      | <user> | $argon2id$v=19$m=1024,p=1,t=1$BcPsdrIsNpFpkpLtDh95FA$PyzvmEPs65/hmc0s |
    And the rows of directus_user_emails:
      | id        | user   | address                  | contact |
      | <address> | <user> | mailed-<run>@example.com | true    |
    And the rows of directus_user_identities:
      | id      | user   | kind      | value     | email     |
      | <proof> | <user> | mail-link | <address> | <address> |
    Then these requests get these responses:
      | request                            | response  |
      | method: POST                       | code: 204 |+
      | path: /auth/password/request       |           |
      | payload:                           |           |
      |   email: mailed-<run>@example.com  |           |
    And these mails were sent:
      | to                       | mail                                  |
      | mailed-<run>@example.com | subject: Password Reset Request       |+
      |                          | link: /mail-link-pages/reset-password |+
      |                          | inlineFiles:                          |+
      |                          |   - scalabus-logo.png                 |

  Scenario: a reset token is refused for another scope or an inactive user
    Given these requests are sent:
      | request                                    | response  |
      | method: POST                               | code: 200 |+
      | path: /users                               |           |
      | payload:                                   |           |
      |   password: user-password                  |           |
      |   emails:                                  |           |
      |     - address: suspended-<run>@example.com |           |
      |   status: suspended                        |           |
    Then these requests get these responses:
      | request                                | response                           |
      | method: POST                           | code: 403                          |+
      | path: /auth/password/reset             | body:                              |
      | payload:                               |   errors:                          |
      |   token: !jwt                          |     - message: >-                  |
      |     email: suspended-<run>@example.com |         Not a password reset token |
      |     scope: invite                      |                                    |
      |     hash: 33c587                       |                                    |
      |   password: reset-password             |                                    |
      | method: POST                           | code: 403                          |+
      | path: /auth/password/reset             | body:                              |
      | payload:                               |   errors:                          |
      |   token: !jwt                          |     - message: Inactive user       |
      |     email: suspended-<run>@example.com |                                    |
      |     scope: password-reset              |                                    |
      |     hash: 33c587                       |                                    |
      |   password: reset-password             |                                    |
    And on postgres the requests ran these statements:
      | request | table                    | select | insert | update | delete |
      | 1       | directus_users           | 1      | 0      | 0      | 0      |
      | 2       | directus_settings        | 1      | 0      | 0      | 0      |
      | 2       | directus_user_emails     | 1      | 0      | 0      | 0      |
      | 2       | directus_user_identities | 1      | 0      | 0      | 0      |
      | 2       | directus_users           | 2      | 0      | 0      | 0      |

  Scenario: a reset token sets the password once
    Given the rows of directus_users:
      | id     | password                                                              |
      | <user> | $argon2id$v=19$m=1024,p=1,t=1$BcPsdrIsNpFpkpLtDh95FA$PyzvmEPs65/hmc0s |
    And the rows of directus_user_emails:
      | id           | user   | address                     | contact |
      | <user-email> | <user> | resetting-<run>@example.com | true    |
    And the rows of directus_user_identities:
      | id           | user   | kind      | value        | email        |
      | <user-proof> | <user> | mail-link | <user-email> | <user-email> |
    Then these requests get these responses:
      | request                                | response                            |
      | method: POST                           | code: 403                           |+
      | path: /auth/password/reset             | body:                               |
      | payload:                               |   errors:                           |
      |   token: !jwt                          |     - message: Bad user credentials |
      |     email: resetting-<run>@example.com |                                     |
      |     scope: password-reset              |                                     |
      |     hash: ffffff                       |                                     |
      |   password: reset-password             |                                     |
      | method: POST                           | code: 204                           |+
      | path: /auth/password/reset             |                                     |
      | payload:                               |                                     |
      |   token: !jwt                          |                                     |
      |     email: resetting-<run>@example.com |                                     |
      |     scope: password-reset              |                                     |
      |     hash: 570182ad                     |                                     |
      |   password: reset-password             |                                     |
      | method: POST                           | code: 403                           |+
      | path: /auth/password/reset             | body:                               |
      | payload:                               |   errors:                           |
      |   token: !jwt                          |     - message: Bad user credentials |
      |     email: resetting-<run>@example.com |                                     |
      |     scope: password-reset              |                                     |
      |     hash: 570182ad                     |                                     |
      |   password: second-password            |                                     |
      | method: POST                           | code: 200                           |+
      | path: /auth/login/email                |                                     |
      | payload:                               |                                     |
      |   email: resetting-<run>@example.com   |                                     |
      |   password: reset-password             |                                     |
    And on postgres the requests ran these statements:
      | request | table                    | select | insert | update | delete |
      | 1       | directus_settings        | 1      | 0      | 0      | 0      |
      | 1       | directus_user_emails     | 1      | 0      | 0      | 0      |
      | 1       | directus_user_identities | 1      | 0      | 0      | 0      |
      | 1       | directus_users           | 2      | 0      | 0      | 0      |
      | 2       | directus_access          | 1      | 0      | 0      | 0      |
      | 2       | directus_activity        | 0      | 1      | 0      | 0      |
      | 2       | directus_revisions       | 0      | 1      | 0      | 0      |
      | 2       | directus_sessions        | 0      | 0      | 0      | 1      |
      | 2       | directus_settings        | 2      | 0      | 0      | 0      |
      | 2       | directus_user_emails     | 4      | 0      | 0      | 0      |
      | 2       | directus_user_identities | 3      | 0      | 0      | 0      |
      | 2       | directus_users           | 3      | 0      | 1      | 0      |
      | 3       | directus_settings        | 1      | 0      | 0      | 0      |
      | 3       | directus_user_emails     | 1      | 0      | 0      | 0      |
      | 3       | directus_user_identities | 1      | 0      | 0      | 0      |
      | 3       | directus_users           | 2      | 0      | 0      | 0      |
      | 4       | directus_access          | 2      | 0      | 0      | 0      |
      | 4       | directus_activity        | 0      | 1      | 0      | 0      |
      | 4       | directus_sessions        | 0      | 1      | 0      | 1      |
      | 4       | directus_settings        | 1      | 0      | 0      | 0      |
      | 4       | directus_user_emails     | 1      | 0      | 0      | 0      |
      | 4       | directus_users           | 2      | 0      | 1      | 0      |

  Scenario: a reset sets the first password of an account with none
    Given the rows of directus_users:
      | id     |
      | <user> |
    And the rows of directus_user_emails:
      | id           | user   | address                      | contact |
      | <user-email> | <user> | nopassword-<run>@example.com | true    |
    And the rows of directus_user_identities:
      | id           | user   | kind      | value        | email        |
      | <user-proof> | <user> | mail-link | <user-email> | <user-email> |
    Then these requests get these responses:
      | request                                 | response                      |
      | method: POST                            | code: 204                     |+
      | path: /auth/password/request            |                               |
      | payload:                                |                               |
      |   email: nopassword-<run>@example.com   |                               |
      | method: POST                            | code: 204                     |+
      | path: /auth/password/reset              |                               |
      | payload:                                |                               |
      |   token: !jwt                           |                               |
      |     email: nopassword-<run>@example.com |                               |
      |     scope: password-reset               |                               |
      |     hash: 33c587                        |                               |
      |   password: reset-password              |                               |
      | method: POST                            | code: 403                     |+
      | path: /auth/password/reset              | body:                         |
      | payload:                                |   errors:                     |
      |   token: !jwt                           |     - message: >-             |
      |     email: nopassword-<run>@example.com |         Bad user credentials  |
      |     scope: password-reset               |                               |
      |     hash: 33c587                        |                               |
      |   password: second-password             |                               |
      | method: POST                            | code: 200                     |+
      | path: /auth/login/email                 |                               |
      | payload:                                |                               |
      |   email: nopassword-<run>@example.com   |                               |
      |   password: reset-password              |                               |
    And these mails were sent:
      | to                           | mail                            |
      | nopassword-<run>@example.com | subject: Password Reset Request |

  Scenario: a reset on an unverified address marks it verified
    Given the rows of directus_users:
      | id     | password                                                              |
      | <user> | $argon2id$v=19$m=1024,p=1,t=1$BcPsdrIsNpFpkpLtDh95FA$PyzvmEPs65/hmc0s |
    And the rows of directus_user_emails:
      | id           | user   | address                      | contact |
      | <user-email> | <user> | unverified-<run>@example.com | true    |
    Then these requests get these responses:
      | request                                 | response                 |
      | method: POST                            | code: 204                |+
      | path: /auth/password/request            |                          |
      | payload:                                |                          |
      |   email: unverified-<run>@example.com   |                          |
      | method: POST                            | code: 204                |+
      | path: /auth/password/reset              |                          |
      | payload:                                |                          |
      |   token: !jwt                           |                          |
      |     email: unverified-<run>@example.com |                          |
      |     scope: password-reset               |                          |
      |     hash: 570182ad                      |                          |
      |   password: reset-password              |                          |
      | method: GET                             | code: 200                |+
      | path: /users/<user>                     | body:                    |
      | query:                                  |   data:                  |
      |   fields: emails.identities.kind        |     emails:              |
      |                                         |     - identities:        |
      |                                         |       - kind: mail-link  |

  Scenario: a reset opens an unverified account
    Given the rows of directus_users:
      | id     | status     |
      | <user> | unverified |
    And the rows of directus_user_emails:
      | id           | user   | address                    | contact |
      | <user-email> | <user> | squatted-<run>@example.com | true    |
    Then these requests get these responses:
      | request                                 | response                |
      | method: POST                            | code: 204               |+
      | path: /auth/password/request            |                         |
      | payload:                                |                         |
      |   email: squatted-<run>@example.com     |                         |
      | method: POST                            | code: 204               |+
      | path: /auth/password/reset              |                         |
      | payload:                                |                         |
      |   token: !jwt                           |                         |
      |     email: squatted-<run>@example.com   |                         |
      |     scope: password-reset               |                         |
      |     hash: 33c587                        |                         |
      |   password: reset-password              |                         |
      | method: POST                            | code: 200               |+
      | path: /auth/login/email                 |                         |
      | payload:                                |                         |
      |   email: squatted-<run>@example.com     |                         |
      |   password: reset-password              |                         |
      | method: GET                             | code: 200               |+
      | path: /users/<user>                     | body:                   |
      | query:                                  |   data:                 |
      |   fields: status,emails.identities.kind |     status: active      |
      |                                         |     emails:             |
      |                                         |     - identities:       |
      |                                         |       - kind: mail-link |
    And these mails were sent:
      | to                         | mail                            |
      | squatted-<run>@example.com | subject: Password Reset Request |

  # 325 A: whoever signed up first with an address of someone else may have left
  # a token or an address of their own. 328 A: the second factor stays, the
  # owner of a migrated account set it
  Scenario: a reset of an unverified contact address keeps the second factor alone
    Given the rows of directus_users:
      | id      | token         | tfa_secret       |
      | <squat> | <squat-token> | JBSWY3DPEHPK3PXP |
    And the rows of directus_user_emails:
      | id     | user    | address                 | contact |
      | <main> | <squat> | squat-<run>@example.com | true    |
      | <side> | <squat> | extra-<run>@example.com | false   |
    And the rows of directus_user_identities:
      | id           | user    | kind      | value  | email  |
      | <side-proof> | <squat> | mail-link | <side> | <side> |
    Then these requests get these responses:
      | request                            | response                                 |
      | as: <squat-token>                  | code: 200                                |+
      | method: GET                        | body:                                    |
      | path: /users/me                    |   data:                                  |
      | query:                             |     id: <squat>                          |
      |   fields: id                       |                                          |
      | method: POST                       | code: 204                                |+
      | path: /auth/password/reset         |                                          |
      | payload:                           |                                          |
      |   token: !jwt                      |                                          |
      |     email: squat-<run>@example.com |                                          |
      |     scope: password-reset          |                                          |
      |     hash: 33c587                   |                                          |
      |   password: reset-password         |                                          |
      | as: <squat-token>                  | code: 401                                |+
      | method: GET                        | body:                                    |
      | path: /users/me                    |   errors:                                |
      | query:                             |     - message: Invalid user credentials. |
      |   fields: id                       |                                          |
      | method: GET                        | code: 200                                |+
      | path: /users/<squat>               | body:                                    |
      | query:                             |   data:                                  |
      |   fields:                          |     token: null                          |
      |     - token                        |     tfa_secret: '**********'             |
      |     - tfa_secret                   |     emails:                              |
      |     - emails.address               |     - address: squat-<run>@example.com   |
      |     - emails.identities.kind       |       identities:                        |
      |   deep[emails][_sort]: -contact    |       - kind: mail-link                  |
      | method: POST                       | code: 401                                |+
      | path: /auth/login/email            | body:                                    |
      | payload:                           |   errors:                                |
      |   email: squat-<run>@example.com   |     - message: Invalid user OTP.         |
      |   password: reset-password         |                                          |
      | method: POST                       | code: 401                                |+
      | path: /auth/login/email            | body:                                    |
      | payload:                           |   errors:                                |
      |   email: extra-<run>@example.com   |     - message: Invalid user credentials. |
      |   password: reset-password         |                                          |
      |   otp: !totp JBSWY3DPEHPK3PXP      |                                          |
      | method: POST                       | code: 200                                |+
      | path: /auth/login/email            |                                          |
      | payload:                           |                                          |
      |   email: squat-<run>@example.com   |                                          |
      |   password: reset-password         |                                          |
      |   otp: !totp JBSWY3DPEHPK3PXP      |                                          |
      | method: GET                        | code: 200                                |+
      | path: /auth-events                 | body:                                    |
      | query:                             |   data:                                  |
      |   fields: event,address            |     - event: address_remove              |
      |   filter[from_user][_eq]: <squat>  |       address: extra-<run>@example.com   |

  Scenario: a reset of a verified contact address keeps the other ways in
    Given the rows of directus_users:
      | id      | token         | tfa_secret       |
      | <owner> | <owner-token> | JBSWY3DPEHPK3PXP |
    And the rows of directus_user_emails:
      | id     | user    | address                 | contact |
      | <main> | <owner> | owner-<run>@example.com | true    |
      | <side> | <owner> | spare-<run>@example.com | false   |
    And the rows of directus_user_identities:
      | id           | user    | kind      | value  | email  |
      | <main-proof> | <owner> | mail-link | <main> | <main> |
      | <side-proof> | <owner> | mail-link | <side> | <side> |
    Then these requests get these responses:
      | request                            | response                               |
      | as: <owner-token>                  | code: 200                              |+
      | method: GET                        | body:                                  |
      | path: /users/me                    |   data:                                |
      | query:                             |     id: <owner>                        |
      |   fields: id                       |                                        |
      | method: POST                       | code: 204                              |+
      | path: /auth/password/reset         |                                        |
      | payload:                           |                                        |
      |   token: !jwt                      |                                        |
      |     email: owner-<run>@example.com |                                        |
      |     scope: password-reset          |                                        |
      |     hash: 33c587                   |                                        |
      |   password: reset-password         |                                        |
      | as: <owner-token>                  | code: 200                              |+
      | method: GET                        | body:                                  |
      | path: /users/me                    |   data:                                |
      | query:                             |     id: <owner>                        |
      |   fields: id                       |                                        |
      | method: GET                        | code: 200                              |+
      | path: /users/<owner>               | body:                                  |
      | query:                             |   data:                                |
      |   fields:                          |     token: '**********'                |
      |     - token                        |     tfa_secret: '**********'           |
      |     - tfa_secret                   |     emails:                            |
      |     - emails.address               |     - address: owner-<run>@example.com |
      |     - emails.identities.kind       |       identities:                      |
      |   deep[emails][_sort]: -contact    |       - kind: mail-link                |
      |                                    |     - address: spare-<run>@example.com |
      |                                    |       identities:                      |
      |                                    |       - kind: mail-link                |
      | method: POST                       | code: 200                              |+
      | path: /auth/login/email            |                                        |
      | payload:                           |                                        |
      |   email: spare-<run>@example.com   |                                        |
      |   password: reset-password         |                                        |
      |   otp: !totp JBSWY3DPEHPK3PXP      |                                        |
      | method: GET                        | code: 200                              |+
      | path: /auth-events                 | body:                                  |
      | query:                             |   data: []                             |
      |   fields: event,address            |                                        |
      |   filter[from_user][_eq]: <owner>  |                                        |

  # 310 A: an address added on the side, or left by who signed up first, never
  # gets the account through its reset
  Scenario: a reset is mailed to the contact address and opens with it alone
    Given the rows of directus_users:
      | id    | password                                                              |
      | <vic> | $argon2id$v=19$m=1024,p=1,t=1$BcPsdrIsNpFpkpLtDh95FA$PyzvmEPs65/hmc0s |
    And the rows of directus_user_emails:
      | id           | user  | address                | contact |
      | <vic-email>  | <vic> | vic-<run>@example.com  | true    |
      | <evil-email> | <vic> | evil-<run>@example.com | false   |
    And the rows of directus_user_identities:
      | id           | user  | kind      | value        | email        |
      | <vic-proof>  | <vic> | mail-link | <vic-email>  | <vic-email>  |
      | <evil-proof> | <vic> | mail-link | <evil-email> | <evil-email> |
    Then these requests get these responses:
      | request                           | response                            |
      | method: POST                      | code: 204                           |+
      | path: /auth/password/request      |                                     |
      | payload:                          |                                     |
      |   email: evil-<run>@example.com   |                                     |
      | method: POST                      | code: 403                           |+
      | path: /auth/password/reset        | body:                               |
      | payload:                          |   errors:                           |
      |   token: !jwt                     |     - message: Bad user credentials |
      |     email: evil-<run>@example.com |                                     |
      |     scope: password-reset         |                                     |
      |     hash: 570182ad                |                                     |
      |   password: evil-password         |                                     |
      | method: POST                      | code: 204                           |+
      | path: /auth/password/reset        |                                     |
      | payload:                          |                                     |
      |   token: !jwt                     |                                     |
      |     email: vic-<run>@example.com  |                                     |
      |     scope: password-reset         |                                     |
      |     hash: 570182ad                |                                     |
      |   password: vic-password          |                                     |
      | method: POST                      | code: 200                           |+
      | path: /auth/login/email           |                                     |
      | payload:                          |                                     |
      |   email: vic-<run>@example.com    |                                     |
      |   password: vic-password          |                                     |
    And these mails were sent:
      | to                    | mail                                  |
      | vic-<run>@example.com | subject: Password Reset Request       |+
      |                       | link: /mail-link-pages/reset-password |
    And on postgres the requests ran these statements:
      | request | table                    | select | insert | update | delete |
      | 1       | directus_settings        | 2      | 0      | 0      | 0      |
      | 1       | directus_user_emails     | 3      | 0      | 0      | 0      |
      | 1       | directus_user_identities | 3      | 0      | 0      | 0      |
      | 1       | directus_users           | 2      | 0      | 0      | 0      |
      | 2       | directus_settings        | 1      | 0      | 0      | 0      |
      | 2       | directus_user_emails     | 1      | 0      | 0      | 0      |
      | 2       | directus_user_identities | 1      | 0      | 0      | 0      |
      | 2       | directus_users           | 2      | 0      | 0      | 0      |
      | 3       | directus_access          | 1      | 0      | 0      | 0      |
      | 3       | directus_activity        | 0      | 1      | 0      | 0      |
      | 3       | directus_revisions       | 0      | 1      | 0      | 0      |
      | 3       | directus_sessions        | 0      | 0      | 0      | 1      |
      | 3       | directus_settings        | 2      | 0      | 0      | 0      |
      | 3       | directus_user_emails     | 4      | 0      | 0      | 0      |
      | 3       | directus_user_identities | 3      | 0      | 0      | 0      |
      | 3       | directus_users           | 3      | 0      | 1      | 0      |

  Scenario: graphql resets the password as REST does
    Given the rows of directus_users:
      | id     | password                                                              |
      | <user> | $argon2id$v=19$m=1024,p=1,t=1$BcPsdrIsNpFpkpLtDh95FA$PyzvmEPs65/hmc0s |
    And the rows of directus_user_emails:
      | id        | user   | address                   | contact |
      | <address> | <user> | graphql-<run>@example.com | true    |
    And the rows of directus_user_identities:
      | id      | user   | kind      | value     | email     |
      | <proof> | <user> | mail-link | <address> | <address> |
    Then these requests get these responses:
      | request                                | response                      |
      | method: POST                           | code: 200                     |+
      | path: /graphql/system                  | body:                         |
      | payload:                               |   data:                       |
      |   query: >-                            |     auth_password_reset: true |
      |     mutation reset($token: String!) {  |                               |
      |     auth_password_reset(token: $token, |                               |
      |     password: "reset-password") }      |                               |
      |   variables:                           |                               |
      |     token: !jwt                        |                               |
      |       email: graphql-<run>@example.com |                               |
      |       scope: password-reset            |                               |
      |       hash: 570182ad                   |                               |
      | method: POST                           | code: 200                     |+
      | path: /auth/login/email                |                               |
      | payload:                               |                               |
      |   email: graphql-<run>@example.com     |                               |
      |   password: reset-password             |                               |
