Feature: An account gets a count of attempts outside its login

  - The password checks outside the login (POST /auth/reauthenticate,
    /users/me/tfa/generate and /enable, /users/emails/verify and
    /verify-proven) count per account, whatever the IP. Past
    auth_login_attempts a check gets 429, the right password included, until
    ACCOUNT_ATTEMPTS_WINDOW ends.
  - The verification mails an account asks for have a count of their own, the
    address another account holds included, and its reset mails another one:
    past it a reset request mails nothing and answers as ever. No step reads
    the mails of an instance of its own: the unit tests count them.
  - The feature runs against an instance of its own, with
    ACCOUNT_ATTEMPTS_WINDOW 1h. Each scenario sets auth_login_attempts, a
    setting every instance shares: the feature puts it back once its scenarios
    ran.
  - A Given states the database rows a scenario starts from. A request
    authenticates as the admin, or as the token it sends `as`. `<run>` stands
    for a value unique to the scenario, and any other `<name>` for a uuid of
    its own but `<first-password-hash>`, the Argon2 hash of `first-password`.
    `!jwt` signs its claims with the instance's secret: a session token.
    A response cell states the keys it checks.

  Scenario: 323 A — guesses on a stolen session stop, the login's count untouched
    Given these requests are sent:
      | request                  | response  |
      | method: PATCH            | code: 200 |+
      | path: /settings          |           |
      | payload:                 |           |
      |   auth_login_attempts: 2 |           |
    And the rows of directus_users:
      | id    | token     | password              |
      | <ada> | ada-<run> | <first-password-hash> |
    And the rows of directus_user_emails:
      | id        | user  | address               | contact |
      | <address> | <ada> | ada-<run>@example.com | true    |
    Then these requests get these responses:
      | request                        | response                          |
      | as: ada-<run>                  | code: 401                         |+
      | method: POST                   | body:                             |
      | path: /auth/reauthenticate     |   errors:                         |
      | payload:                       |     - extensions:                 |
      |   password: guess-1            |         code: INVALID_CREDENTIALS |
      # The same count over GraphQL
      | as: ada-<run>                  | code: 200                         |+
      | method: POST                   | body:                             |
      | path: /graphql/system          |   errors:                         |
      | payload:                       |     - extensions:                 |
      |   query: >-                    |         code: INVALID_CREDENTIALS |
      |     mutation {                 |                                   |
      |     users_me_tfa_generate(     |                                   |
      |     password: "guess-2")       |                                   |
      |     { secret } }               |                                   |
      | as: ada-<run>                  | code: 429                         |+
      | method: POST                   | body:                             |
      | path: /auth/reauthenticate     |   errors:                         |
      | payload:                       |     - extensions:                 |
      |   password: first-password     |         code: REQUESTS_EXCEEDED   |
      |                                |         limit: 2                  |
      | as: ada-<run>                  | code: 200                         |+
      | method: POST                   | body:                             |
      | path: /graphql/system          |   errors:                         |
      | payload:                       |     - extensions:                 |
      |   query: >-                    |         code: REQUESTS_EXCEEDED   |
      |     mutation {                 |         limit: 2                  |
      |     users_me_tfa_generate(     |                                   |
      |     password: "first-password" |                                   |
      |     ) { secret } }             |                                   |
      | method: POST                   | code: 200                         |+
      | path: /auth/login/email        |                                   |
      | payload:                       |                                   |
      |   email: ada-<run>@example.com |                                   |
      |   password: first-password     |                                   |

  Scenario: 323 A — the right password gives the attempts back
    Given these requests are sent:
      | request                  | response  |
      | method: PATCH            | code: 200 |+
      | path: /settings          |           |
      | payload:                 |           |
      |   auth_login_attempts: 2 |           |
    And the rows of directus_users:
      | id    | token     | password              |
      | <ada> | ada-<run> | <first-password-hash> |
    And the rows of directus_user_emails:
      | id        | user  | address               | contact |
      | <address> | <ada> | ada-<run>@example.com | true    |
    And the rows of directus_user_identities:
      | id      | user  | kind      | value     | email     |
      | <proof> | <ada> | mail-link | <address> | <address> |
    Then these requests get these responses:
      | request                      | response  |
      | as: ada-<run>                | code: 401 |+
      | method: POST                 |           |
      | path: /users/me/tfa/generate |           |
      | payload:                     |           |
      |   password: guess-1          |           |
      | as: ada-<run>                | code: 200 |+
      | method: POST                 |           |
      | path: /users/me/tfa/generate |           |
      | payload:                     |           |
      |   password: first-password   |           |
      | as: ada-<run>                | code: 401 |+
      | method: POST                 |           |
      | path: /users/me/tfa/generate |           |
      | payload:                     |           |
      |   password: guess-2          |           |
      | as: ada-<run>                | code: 401 |+
      | method: POST                 |           |
      | path: /users/me/tfa/generate |           |
      | payload:                     |           |
      |   password: guess-3          |           |

  Scenario: 461 A — each wrong OTP after the right password spends an attempt
    Given these requests are sent:
      | request                  | response  |
      | method: PATCH            | code: 200 |+
      | path: /settings          |           |
      | payload:                 |           |
      |   auth_login_attempts: 2 |           |
    And the rows of directus_users:
      | id    | token     | password              | tfa_secret       |
      | <ivo> | ivo-<run> | <first-password-hash> | JBSWY3DPEHPK3PXP |
    Then these requests get these responses:
      | request                    | response                         |
      | as: ivo-<run>              | code: 401                        |+
      | method: POST               | body:                            |
      | path: /auth/reauthenticate |   errors:                        |
      | payload:                   |     - message: Invalid user OTP. |
      |   password: first-password |       extensions:                |
      |   otp: '000001'            |         code: INVALID_OTP        |
      | as: ivo-<run>              | code: 401                        |+
      | method: POST               | body:                            |
      | path: /auth/reauthenticate |   errors:                        |
      | payload:                   |     - message: Invalid user OTP. |
      |   password: first-password |       extensions:                |
      |   otp: '000002'            |         code: INVALID_OTP        |
      | as: ivo-<run>              | code: 429                        |+
      | method: POST               | body:                            |
      | path: /auth/reauthenticate |   errors:                        |
      | payload:                   |     - extensions:                |
      |   password: first-password |         code: REQUESTS_EXCEEDED  |
      |   otp: '000003'            |         limit: 2                 |

  Scenario: 461 A — a TFA enable with the right password gives no attempt back
    Given these requests are sent:
      | request                  | response  |
      | method: PATCH            | code: 200 |+
      | path: /settings          |           |
      | payload:                 |           |
      |   auth_login_attempts: 2 |           |
    And the rows of directus_users:
      | id    | token     | password              | tfa_secret       |
      | <ivo> | ivo-<run> | <first-password-hash> | JBSWY3DPEHPK3PXP |
    Then these requests get these responses:
      | request                    | response                         |
      | as: ivo-<run>              | code: 401                        |+
      | method: POST               | body:                            |
      | path: /auth/reauthenticate |   errors:                        |
      | payload:                   |     - message: Invalid user OTP. |
      |   password: first-password |       extensions:                |
      |   otp: '000001'            |         code: INVALID_OTP        |
      | as: ivo-<run>              | code: 400                        |+
      | method: POST               | body:                            |
      | path: /users/me/tfa/enable |   errors:                        |
      | payload:                   |     - message: >-                |
      |   password: first-password |         Invalid payload. TFA     |
      |   secret: KRSXG5CTMVRXEZLU |         Secret is already set    |
      |   otp: '000002'            |         for this user.           |
      | as: ivo-<run>              | code: 429                        |+
      | method: POST               | body:                            |
      | path: /auth/reauthenticate |   errors:                        |
      | payload:                   |     - extensions:                |
      |   password: first-password |         code: REQUESTS_EXCEEDED  |
      |   otp: '000003'            |         limit: 2                 |

  Scenario: 312 A — a held address spends the mails of an account too
    Given these requests are sent:
      | request                  | response  |
      | method: PATCH            | code: 200 |+
      | path: /settings          |           |
      | payload:                 |           |
      |   auth_login_attempts: 2 |           |
    And the rows of directus_users:
      | id    |
      | <ada> |
      | <bob> |
    And the rows of directus_user_emails:
      | id            | user  | address               | contact |
      | <ada-address> | <ada> | ada-<run>@example.com | true    |
      | <bob-address> | <bob> | bob-<run>@example.com | true    |
    And the rows of directus_user_identities:
      | id          | user  | kind      | value         | email         |
      | <bob-proof> | <bob> | mail-link | <bob-address> | <bob-address> |
    And the rows of directus_sessions:
      | token     | user  | login_id | expires              | last_reauthentication |
      | ada-<run> | <ada> | <login>  | 2100-01-01T00:00:00Z | 2100-01-01T00:00:00Z  |
    Then these requests get these responses:
      | request                           | response                        |
      | as: !jwt                          | code: 204                       |+
      |   id: <ada>                       |                                 |
      |   role: null                      |                                 |
      |   app_access: false               |                                 |
      |   admin_access: false             |                                 |
      |   session: ada-<run>              |                                 |
      | method: POST                      |                                 |
      | path: /users/me/emails            |                                 |
      | payload:                          |                                 |
      |   address: new-<run>@example.com  |                                 |
      | as: !jwt                          | code: 400                       |+
      |   id: <ada>                       |                                 |
      |   role: null                      |                                 |
      |   app_access: false               |                                 |
      |   admin_access: false             |                                 |
      |   session: ada-<run>              |                                 |
      | method: POST                      |                                 |
      | path: /users/me/emails            |                                 |
      | payload:                          |                                 |
      |   address: bob-<run>@example.com  |                                 |
      | as: !jwt                          | code: 429                       |+
      |   id: <ada>                       | body:                           |
      |   role: null                      |   errors:                       |
      |   app_access: false               |     - extensions:               |
      |   admin_access: false             |         code: REQUESTS_EXCEEDED |
      |   session: ada-<run>              |         limit: 2                |
      | method: POST                      |                                 |
      | path: /users/me/emails            |                                 |
      | payload:                          |                                 |
      |   address: bob-<run>@example.com  |                                 |
      | as: !jwt                          | code: 429                       |+
      |   id: <ada>                       | body:                           |
      |   role: null                      |   errors:                       |
      |   app_access: false               |     - extensions:               |
      |   admin_access: false             |         code: REQUESTS_EXCEEDED |
      |   session: ada-<run>              |         limit: 2                |
      | method: POST                      |                                 |
      | path: /users/me/emails            |                                 |
      | payload:                          |                                 |
      |   address: free-<run>@example.com |                                 |

  Scenario: 312 A — reset requests past the count answer as ever
    Given these requests are sent:
      | request                  | response  |
      | method: PATCH            | code: 200 |+
      | path: /settings          |           |
      | payload:                 |           |
      |   auth_login_attempts: 2 |           |
    And the rows of directus_users:
      | id    | password              |
      | <ada> | <first-password-hash> |
    And the rows of directus_user_emails:
      | id        | user  | address               | contact |
      | <address> | <ada> | ada-<run>@example.com | true    |
    And the rows of directus_user_identities:
      | id      | user  | kind      | value     | email     |
      | <proof> | <ada> | mail-link | <address> | <address> |
    Then these requests get these responses:
      | request                               | response                        |
      | method: POST                          | code: 204                       |+
      | path: /auth/password/request          |                                 |
      | payload:                              |                                 |
      |   email: ada-<run>@example.com        |                                 |
      | method: POST                          | code: 204                       |+
      | path: /auth/password/request          |                                 |
      | payload:                              |                                 |
      |   email: ada-<run>@example.com        |                                 |
      | method: POST                          | code: 204                       |+
      | path: /auth/password/request          |                                 |
      | payload:                              |                                 |
      |   email: ada-<run>@example.com        |                                 |
      | method: POST                          | code: 200                       |+
      | path: /graphql/system                 | body:                           |
      | payload:                              |   data:                         |
      |   query: >-                           |     auth_password_request: true |
      |     mutation { auth_password_request( |                                 |
      |     email: "ada-<run>@example.com") } |                                 |
      # Neither the login's count nor the password checks' is spent
      | method: POST                          | code: 200                       |+
      | path: /auth/login/email               |                                 |
      | payload:                              |                                 |
      |   email: ada-<run>@example.com        |                                 |
      |   password: first-password            |                                 |

  Scenario: 312 A — registrations of a held address past the count answer as ever
    Given these requests are sent:
      | request                                  | response  |
      | method: PATCH                            | code: 200 |+
      | path: /settings                          |           |
      | payload:                                 |           |
      |   auth_login_attempts: 2                 |           |
      |   public_registration: true              |           |
      |   public_registration_verify_email: true |           |
      |   public_registration_email_filter: null |           |
    And the rows of directus_users:
      | id    |
      | <ada> |
    And the rows of directus_user_emails:
      | id        | user  | address               | contact |
      | <address> | <ada> | ada-<run>@example.com | true    |
    And the rows of directus_user_identities:
      | id      | user  | kind      | value     | email     |
      | <proof> | <ada> | mail-link | <address> | <address> |
    Then these requests get these responses:
      | request                                       | response   |
      | method: POST                                  | code: 204  |+
      | path: /users/register/email                   |            |
      | payload:                                      |            |
      |   email: ada-<run>@example.com                |            |
      |   password: registered-password               |            |
      | method: POST                                  | code: 204  |+
      | path: /users/register/email                   |            |
      | payload:                                      |            |
      |   email: ada-<run>@example.com                |            |
      |   password: registered-password               |            |
      | method: POST                                  | code: 204  |+
      | path: /users/register/email                   |            |
      | payload:                                      |            |
      |   email: ada-<run>@example.com                |            |
      |   password: registered-password               |            |
      | method: GET                                   | code: 200  |+
      | path: /auth-events                            | body:      |
      | query:                                        |   data: [] |
      |   fields: event                               |            |
      |   filter[address][_eq]: ada-<run>@example.com |            |

  Scenario: an instance with no attempts setting counts no guess
    Given these requests are sent:
      | request                     | response  |
      | method: PATCH               | code: 200 |+
      | path: /settings             |           |
      | payload:                    |           |
      |   auth_login_attempts: null |           |
    And the rows of directus_users:
      | id    | token     | password              |
      | <ada> | ada-<run> | <first-password-hash> |
    And the rows of directus_user_emails:
      | id        | user  | address               | contact |
      | <address> | <ada> | ada-<run>@example.com | true    |
    And the rows of directus_user_identities:
      | id      | user  | kind      | value     | email     |
      | <proof> | <ada> | mail-link | <address> | <address> |
    Then these requests get these responses:
      | request                      | response  |
      | as: ada-<run>                | code: 401 |+
      | method: POST                 |           |
      | path: /users/me/tfa/generate |           |
      | payload:                     |           |
      |   password: guess-1          |           |
      | as: ada-<run>                | code: 401 |+
      | method: POST                 |           |
      | path: /users/me/tfa/generate |           |
      | payload:                     |           |
      |   password: guess-2          |           |
      | as: ada-<run>                | code: 401 |+
      | method: POST                 |           |
      | path: /users/me/tfa/generate |           |
      | payload:                     |           |
      |   password: guess-3          |           |
      | as: ada-<run>                | code: 200 |+
      | method: POST                 |           |
      | path: /users/me/tfa/generate |           |
      | payload:                     |           |
      |   password: first-password   |           |
