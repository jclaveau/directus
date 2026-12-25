Feature: An IP past its login or registration budget is refused

  - An instance starts from the shared environment, which lists
    AUTH_PROVIDERS "email,saml" and turns RATE_LIMITER_ENABLED,
    RATE_LIMITER_AUTH_ENABLED and RATE_LIMITER_REGISTRATION_ENABLED off. The
    variables a scenario lists override it.
  - The provider "corp" is an oauth2 provider whose URLs no server answers:
    its start redirects to its authorize URL, its callback without a flow
    cookie to the login page.
  - Every request comes from the same IP and authenticates as nobody, unless
    it names the token it sends `as`. A BLOCK_DURATION blocks the IP from its
    first request past the budget, so the 429 retries after that duration
    whatever the time the requests took.
  - A Given states the database rows a scenario starts from. `<run>` stands
    for a value unique to the scenario, `<first-password-hash>` for the
    argon2 hash of "first-password", and any other `<name>` for a uuid of its
    own.
  - A request cell's "cookies: saml flow: register" posts the flow cookie
    that GET /users/register/saml?redirect=/admin/login sets, with the
    RelayState of its redirect and no SAMLResponse: the ACS refuses that
    answer and redirects to USER_LOGIN_URL.
  - A response cell states the keys it checks: code, headers and body. In a
    response, $USER_LOGIN_URL is the instance's USER_LOGIN_URL, the login page
    a redirect sends back to, never /admin.
  - A socket opens on the instance's /websocket at its first frame. A `sent`
    cell is a frame the socket sends, its `received` cell lists every frame
    the socket gets after it.
  - Database 12 of the docker Redis is this feature's alone.

  Scenario: the sso start past the auth budget redirects to the login page
    When an instance starts with these variables:
      | variable                         | value                        |
      | AUTH_PROVIDERS                   | email,saml,corp              |
      | AUTH_CORP_PROTOCOL               | oauth2                       |
      | AUTH_CORP_CLIENT_ID              | corp-client                  |
      | AUTH_CORP_CLIENT_SECRET          | corp-secret                  |
      | AUTH_CORP_AUTHORIZE_URL          | http://127.0.0.1:1/authorize |
      | AUTH_CORP_ACCESS_URL             | http://127.0.0.1:1/token     |
      | AUTH_CORP_PROFILE_URL            | http://127.0.0.1:1/profile   |
      | AUTH_CORP_REQUIRE_VERIFIED_EMAIL | false                        |
      | RATE_LIMITER_AUTH_ENABLED        | true                         |
      | RATE_LIMITER_AUTH_POINTS         | 2                            |
      | RATE_LIMITER_AUTH_BLOCK_DURATION | 45                           |
    Then these requests get these responses:
      | request                         | response                       |
      | method: GET                     | code: 302                      |+
      | path: /auth/login/corp          |                                |
      | method: GET                     | code: 302                      |+
      | path: /auth/login/saml          |                                |
      | method: GET                     | code: 302                      |+
      | path: /auth/login/corp          | headers:                       |
      |                                 |   location:                    |
      |                                 |     "$USER_LOGIN_URL\          |
      |                                 |     ?reason=REQUESTS_EXCEEDED" |
      | method: GET                     | code: 302                      |+
      | path: /users/me/identities/corp | headers:                       |
      |                                 |   location:                    |
      |                                 |     "$USER_LOGIN_URL\          |
      |                                 |     ?reason=REQUESTS_EXCEEDED" |
      | method: GET                     | code: 302                      |+
      | path: /users/register/corp      | headers:                       |
      |                                 |   location:                    |
      |                                 |     "$USER_LOGIN_URL\          |
      |                                 |     ?reason=REQUESTS_EXCEEDED" |

  Scenario: the sso callback past the auth budget redirects to the login page
    When an instance starts with these variables:
      | variable                         | value                        |
      | AUTH_PROVIDERS                   | email,saml,corp              |
      | AUTH_CORP_PROTOCOL               | oauth2                       |
      | AUTH_CORP_CLIENT_ID              | corp-client                  |
      | AUTH_CORP_CLIENT_SECRET          | corp-secret                  |
      | AUTH_CORP_AUTHORIZE_URL          | http://127.0.0.1:1/authorize |
      | AUTH_CORP_ACCESS_URL             | http://127.0.0.1:1/token     |
      | AUTH_CORP_PROFILE_URL            | http://127.0.0.1:1/profile   |
      | AUTH_CORP_REQUIRE_VERIFIED_EMAIL | false                        |
      | RATE_LIMITER_AUTH_ENABLED        | true                         |
      | RATE_LIMITER_AUTH_POINTS         | 1                            |
      | RATE_LIMITER_AUTH_BLOCK_DURATION | 45                           |
    Then these requests get these responses:
      | request                                  | response                         |
      | method: GET                              | code: 302                        |+
      | path: /auth/login/corp/callback          | headers:                         |
      |                                          |   location:                      |
      |                                          |     "$USER_LOGIN_URL\            |
      |                                          |     ?reason=INVALID_CREDENTIALS" |
      | method: GET                              | code: 302                        |+
      | path: /auth/login/corp/callback          | headers:                         |
      |                                          |   location:                      |
      |                                          |     "$USER_LOGIN_URL\            |
      |                                          |     ?reason=REQUESTS_EXCEEDED"   |
      | method: GET                              | code: 302                        |+
      | path: /users/me/identities/corp/callback | headers:                         |
      |                                          |   location:                      |
      |                                          |     "$USER_LOGIN_URL\            |
      |                                          |     ?reason=REQUESTS_EXCEEDED"   |
      | method: GET                              | code: 302                        |+
      | path: /users/register/corp/callback      | headers:                         |
      |                                          |   location:                      |
      |                                          |     "$USER_LOGIN_URL\            |
      |                                          |     ?reason=REQUESTS_EXCEEDED"   |
      | method: POST                             | code: 302                        |+
      | path: /auth/login/saml/acs               | headers:                         |
      |                                          |   location:                      |
      |                                          |     "$USER_LOGIN_URL\            |
      |                                          |     ?reason=REQUESTS_EXCEEDED"   |

  Scenario: an sso register spends the budget of the email register
    When an instance starts with these variables:
      | variable                                 | value                        |
      | AUTH_PROVIDERS                           | email,saml,corp              |
      | AUTH_CORP_PROTOCOL                       | oauth2                       |
      | AUTH_CORP_CLIENT_ID                      | corp-client                  |
      | AUTH_CORP_CLIENT_SECRET                  | corp-secret                  |
      | AUTH_CORP_AUTHORIZE_URL                  | http://127.0.0.1:1/authorize |
      | AUTH_CORP_ACCESS_URL                     | http://127.0.0.1:1/token     |
      | AUTH_CORP_PROFILE_URL                    | http://127.0.0.1:1/profile   |
      | AUTH_CORP_REQUIRE_VERIFIED_EMAIL         | false                        |
      | RATE_LIMITER_REGISTRATION_ENABLED        | true                         |
      | RATE_LIMITER_REGISTRATION_POINTS         | 1                            |
      | RATE_LIMITER_REGISTRATION_BLOCK_DURATION | 45                           |
    Then these requests get these responses:
      | request                             | response                        |
      | method: GET                         | code: 302                       |+
      | path: /users/register/corp/callback |                                 |
      | method: POST                        | code: 429                       |+
      | path: /users/register/email         | headers:                        |
      | payload:                            |   retry-after: '45'             |
      |   email: rate-limited@example.com   | body:                           |
      |   password: any                     |   errors:                       |
      |                                     |     - message: >-               |
      |                                     |         Too many requests,      |
      |                                     |         retry after 45s.        |
      |                                     |       extensions:               |
      |                                     |         code: REQUESTS_EXCEEDED |
      |                                     |         limit: 1                |

  Scenario: a SAML register, done at the login's ACS, spends the email register's budget
    When an instance starts with these variables:
      | variable                                 | value      |
      | AUTH_PROVIDERS                           | email,saml |
      | RATE_LIMITER_REGISTRATION_ENABLED        | true       |
      | RATE_LIMITER_REGISTRATION_POINTS         | 1          |
      | RATE_LIMITER_REGISTRATION_BLOCK_DURATION | 45         |
    Then these requests get these responses:
      | request                           | response                        |
      | method: POST                      | code: 302                       |+
      | path: /auth/login/saml/acs        |                                 |
      | cookies:                          |                                 |
      |   saml flow: register             |                                 |
      | method: POST                      | code: 429                       |+
      | path: /users/register/email       | headers:                        |
      | payload:                          |   retry-after: '45'             |
      |   email: rate-limited@example.com | body:                           |
      |   password: any                   |   errors:                       |
      |                                   |     - message: >-               |
      |                                   |         Too many requests,      |
      |                                   |         retry after 45s.        |
      |                                   |       extensions:               |
      |                                   |         code: REQUESTS_EXCEEDED |
      |                                   |         limit: 1                |

  Scenario: past the registration budget, the sso and SAML register callbacks redirect
    When an instance starts with these variables:
      | variable                                 | value                        |
      | AUTH_PROVIDERS                           | email,saml,corp              |
      | AUTH_CORP_PROTOCOL                       | oauth2                       |
      | AUTH_CORP_CLIENT_ID                      | corp-client                  |
      | AUTH_CORP_CLIENT_SECRET                  | corp-secret                  |
      | AUTH_CORP_AUTHORIZE_URL                  | http://127.0.0.1:1/authorize |
      | AUTH_CORP_ACCESS_URL                     | http://127.0.0.1:1/token     |
      | AUTH_CORP_PROFILE_URL                    | http://127.0.0.1:1/profile   |
      | AUTH_CORP_REQUIRE_VERIFIED_EMAIL         | false                        |
      | RATE_LIMITER_REGISTRATION_ENABLED        | true                         |
      | RATE_LIMITER_REGISTRATION_POINTS         | 1                            |
      | RATE_LIMITER_REGISTRATION_BLOCK_DURATION | 45                           |
    Then these requests get these responses:
      | request                             | response                       |
      | method: GET                         | code: 302                      |+
      | path: /users/register/corp/callback |                                |
      | method: GET                         | code: 302                      |+
      | path: /users/register/corp/callback | headers:                       |
      |                                     |   location:                    |
      |                                     |     "$USER_LOGIN_URL\          |
      |                                     |     ?reason=REQUESTS_EXCEEDED" |
      |                                     |   retry-after: '45'            |
      | method: POST                        | code: 302                      |+
      | path: /auth/login/saml/acs          | headers:                       |
      | cookies:                            |   location:                    |
      |   saml flow: register               |     "$USER_LOGIN_URL\          |
      |                                     |     ?reason=REQUESTS_EXCEEDED" |
      |                                     |   retry-after: '45'            |

  Scenario: on a redis store, ordinary requests leave the registration budget whole
    When an instance starts with these variables:
      | variable                          | value                     |
      | REDIS                             | redis://localhost:6108/12 |
      | RATE_LIMITER_ENABLED              | true                      |
      | RATE_LIMITER_STORE                | redis                     |
      | RATE_LIMITER_DURATION             | 60                        |
      | RATE_LIMITER_REGISTRATION_ENABLED | true                      |
    Then these requests get these responses:
      | request                           | response                |
      | method: GET                       | code: 200               |+
      | path: /server/info                |                         |
      | method: GET                       | code: 200               |+
      | path: /server/info                |                         |
      | method: GET                       | code: 200               |+
      | path: /server/info                |                         |
      | method: GET                       | code: 200               |+
      | path: /server/info                |                         |
      | method: GET                       | code: 200               |+
      | path: /server/info                |                         |
      | method: POST                      | code: 403               |+
      | path: /users/register/email       | body:                   |
      | payload:                          |   errors:               |
      |   email: whole-budget@example.com |     - extensions:       |
      |   password: any                   |         code: FORBIDDEN |

  Scenario: a wrong password past the auth budget is refused, whatever the account
    # CodeQL 73: one IP spraying passwords at every account
    Given the rows of directus_users:
      | id    | password              |
      | <ann> | <first-password-hash> |
      | <bob> | <first-password-hash> |
    And the rows of directus_user_emails:
      | id         | user  | address               | contact |
      | <ann-mail> | <ann> | ann-<run>@example.com | true    |
      | <bob-mail> | <bob> | bob-<run>@example.com | true    |
    And the rows of directus_user_identities:
      | id          | user  | kind      | value      | email      |
      | <ann-proof> | <ann> | mail-link | <ann-mail> | <ann-mail> |
      | <bob-proof> | <bob> | mail-link | <bob-mail> | <bob-mail> |
    When an instance starts with these variables:
      | variable                         | value |
      | RATE_LIMITER_AUTH_ENABLED        | true  |
      | RATE_LIMITER_AUTH_POINTS         | 1     |
      | RATE_LIMITER_AUTH_BLOCK_DURATION | 45    |
    Then these requests get these responses:
      | request                        | response                          |
      | method: POST                   | code: 401                         |+
      | path: /auth/login/email        | body:                             |
      | payload:                       |   errors:                         |
      |   email: ann-<run>@example.com |     - message: >-                 |
      |   password: wrong-password     |         Invalid user credentials. |
      |                                |       extensions:                 |
      |                                |         code: INVALID_CREDENTIALS |
      | method: POST                   | code: 429                         |+
      | path: /auth/login/email        | headers:                          |
      | payload:                       |   retry-after: '45'               |
      |   email: bob-<run>@example.com | body:                             |
      |   password: wrong-password     |   errors:                         |
      |                                |     - message: >-                 |
      |                                |         Too many requests,        |
      |                                |         retry after 45s.          |
      |                                |       extensions:                 |
      |                                |         code: REQUESTS_EXCEEDED   |
      |                                |         limit: 1                  |

  Scenario: a GraphQL auth_login past the auth budget is refused
    # The twin of POST /auth/login/email
    Given the rows of directus_users:
      | id    | password              |
      | <ann> | <first-password-hash> |
    And the rows of directus_user_emails:
      | id         | user  | address               | contact |
      | <ann-mail> | <ann> | ann-<run>@example.com | true    |
    And the rows of directus_user_identities:
      | id          | user  | kind      | value      | email      |
      | <ann-proof> | <ann> | mail-link | <ann-mail> | <ann-mail> |
    When an instance starts with these variables:
      | variable                         | value |
      | RATE_LIMITER_AUTH_ENABLED        | true  |
      | RATE_LIMITER_AUTH_POINTS         | 1     |
      | RATE_LIMITER_AUTH_BLOCK_DURATION | 45    |
    Then these requests get these responses:
      | request                            | response                          |
      | method: POST                       | code: 200                         |+
      | path: /graphql/system              | body:                             |
      | payload:                           |   errors:                         |
      |   query: >-                        |     - message: >-                 |
      |     mutation { auth_login(         |         Invalid user credentials. |
      |     email: "ann-<run>@example.com" |       extensions:                 |
      |     password: "guess-1")           |         code: INVALID_CREDENTIALS |
      |     { access_token } }             |                                   |
      | method: POST                       | code: 200                         |+
      | path: /graphql/system              | headers:                          |
      | payload:                           |   retry-after: '45'               |
      |   query: >-                        | body:                             |
      |     mutation { auth_login(         |   errors:                         |
      |     email: "ann-<run>@example.com" |     - message: >-                 |
      |     password: "guess-2")           |         Too many requests,        |
      |     { access_token } }             |         retry after 45s.          |
      |                                    |       extensions:                 |
      |                                    |         code: REQUESTS_EXCEEDED   |
      |                                    |         limit: 1                  |

  Scenario: a GraphQL users_me_tfa_generate past the auth budget is refused
    # CodeQL 22: the twin of POST /users/me/tfa/generate, a stolen session
    # guessing the password
    Given the rows of directus_users:
      | id              | token               | password              |
      | <session-owner> | session-owner-<run> | <first-password-hash> |
    When an instance starts with these variables:
      | variable                         | value |
      | RATE_LIMITER_AUTH_ENABLED        | true  |
      | RATE_LIMITER_AUTH_POINTS         | 1     |
      | RATE_LIMITER_AUTH_BLOCK_DURATION | 45    |
    Then these requests get these responses:
      | request                     | response                          |
      | as: session-owner-<run>     | code: 200                         |+
      | method: POST                | body:                             |
      | path: /graphql/system       |   errors:                         |
      | payload:                    |     - message: >-                 |
      |   query: >-                 |         Invalid user credentials. |
      |     mutation {              |       extensions:                 |
      |       users_me_tfa_generate |         code: INVALID_CREDENTIALS |
      |       (password: "guess-1") |                                   |
      |       { secret } }          |                                   |
      | as: session-owner-<run>     | code: 200                         |+
      | method: POST                | headers:                          |
      | path: /graphql/system       |   retry-after: '45'               |
      | payload:                    | body:                             |
      |   query: >-                 |   errors:                         |
      |     mutation {              |     - message: >-                 |
      |       users_me_tfa_generate |         Too many requests,        |
      |       (password: "guess-2") |         retry after 45s.          |
      |       { secret } }          |       extensions:                 |
      |                             |         code: REQUESTS_EXCEEDED   |
      |                             |         limit: 1                  |

  Scenario: a password of tfa/enable past the auth budget is refused (313 A)
    Given the rows of directus_users:
      | id              | token               | password              |
      | <session-owner> | session-owner-<run> | <first-password-hash> |
    When an instance starts with these variables:
      | variable                         | value |
      | RATE_LIMITER_AUTH_ENABLED        | true  |
      | RATE_LIMITER_AUTH_POINTS         | 1     |
      | RATE_LIMITER_AUTH_BLOCK_DURATION | 45    |
    Then these requests get these responses:
      | request                    | response                          |
      | as: session-owner-<run>    | code: 401                         |+
      | method: POST               | body:                             |
      | path: /users/me/tfa/enable |   errors:                         |
      | payload:                   |     - message: >-                 |
      |   secret: JBSWY3DPEHPK3PXP |         Invalid user credentials. |
      |   otp: '000000'            |                                   |
      |   password: guess-1        |                                   |
      | as: session-owner-<run>    | code: 429                         |+
      | method: POST               | headers:                          |
      | path: /users/me/tfa/enable |   retry-after: '45'               |
      | payload:                   | body:                             |
      |   secret: JBSWY3DPEHPK3PXP |   errors:                         |
      |   otp: '000000'            |     - message: >-                 |
      |   password: guess-2        |         Too many requests,        |
      |                            |         retry after 45s.          |
      |                            |       extensions:                 |
      |                            |         code: REQUESTS_EXCEEDED   |
      |                            |         limit: 1                  |

  Scenario: a GraphQL users_me_tfa_enable past the auth budget is refused (313 A)
    Given the rows of directus_users:
      | id              | token               | password              |
      | <session-owner> | session-owner-<run> | <first-password-hash> |
    When an instance starts with these variables:
      | variable                         | value |
      | RATE_LIMITER_AUTH_ENABLED        | true  |
      | RATE_LIMITER_AUTH_POINTS         | 1     |
      | RATE_LIMITER_AUTH_BLOCK_DURATION | 45    |
    Then these requests get these responses:
      | request                   | response                          |
      | as: session-owner-<run>   | code: 200                         |+
      | method: POST              | body:                             |
      | path: /graphql/system     |   errors:                         |
      | payload:                  |     - message: >-                 |
      |   query: >-               |         Invalid user credentials. |
      |     mutation {            |       extensions:                 |
      |       users_me_tfa_enable |         code: INVALID_CREDENTIALS |
      |       (secret: "x",       |                                   |
      |       otp: "000000",      |                                   |
      |       password: "guess-1" |                                   |
      |       ) }                 |                                   |
      | as: session-owner-<run>   | code: 200                         |+
      | method: POST              | headers:                          |
      | path: /graphql/system     |   retry-after: '45'               |
      | payload:                  | body:                             |
      |   query: >-               |   errors:                         |
      |     mutation {            |     - message: >-                 |
      |       users_me_tfa_enable |         Too many requests,        |
      |       (secret: "x",       |         retry after 45s.          |
      |       otp: "000000",      |       extensions:                 |
      |       password: "guess-2" |         code: REQUESTS_EXCEEDED   |
      |       ) }                 |         limit: 1                  |

  Scenario: a GraphQL users_me_tfa_disable past the auth budget is refused
    # CodeQL 23: the twin of POST /users/me/tfa/disable, a stolen session
    # guessing the OTP
    Given the rows of directus_users:
      | id              | token               | tfa_secret       |
      | <session-owner> | session-owner-<run> | JBSWY3DPEHPK3PXP |
    When an instance starts with these variables:
      | variable                         | value |
      | RATE_LIMITER_AUTH_ENABLED        | true  |
      | RATE_LIMITER_AUTH_POINTS         | 1     |
      | RATE_LIMITER_AUTH_BLOCK_DURATION | 45    |
    Then these requests get these responses:
      | request                    | response                        |
      | as: session-owner-<run>    | code: 200                       |+
      | method: POST               | body:                           |
      | path: /graphql/system      |   errors:                       |
      | payload:                   |     - message: >-               |
      |   query: >-                |         Invalid payload.        |
      |     mutation {             |         "otp" is invalid.       |
      |       users_me_tfa_disable |       extensions:               |
      |       (otp: "000000") }    |         code: INVALID_PAYLOAD   |
      | as: session-owner-<run>    | code: 200                       |+
      | method: POST               | headers:                        |
      | path: /graphql/system      |   retry-after: '45'             |
      | payload:                   | body:                           |
      |   query: >-                |   errors:                       |
      |     mutation {             |     - message: >-               |
      |       users_me_tfa_disable |         Too many requests,      |
      |       (otp: "000001") }    |         retry after 45s.        |
      |                            |       extensions:               |
      |                            |         code: REQUESTS_EXCEEDED |
      |                            |         limit: 1                |

  Scenario: a socket's email and password auth past the auth budget is refused
    # The twin of POST /auth/login/email on a WEBSOCKETS_REST_AUTH public
    # socket, which stays open past the budget
    Given the rows of directus_users:
      | id    | password              |
      | <ann> | <first-password-hash> |
    And the rows of directus_user_emails:
      | id         | user  | address               | contact |
      | <ann-mail> | <ann> | ann-<run>@example.com | true    |
    And the rows of directus_user_identities:
      | id          | user  | kind      | value      | email      |
      | <ann-proof> | <ann> | mail-link | <ann-mail> | <ann-mail> |
    When an instance starts with these variables:
      | variable                         | value  |
      | WEBSOCKETS_REST_AUTH             | public |
      | RATE_LIMITER_AUTH_ENABLED        | true   |
      | RATE_LIMITER_AUTH_POINTS         | 1      |
      | RATE_LIMITER_AUTH_BLOCK_DURATION | 45     |
    Then the socket exchanges these frames:
      | sent                         | received                     |
      | type: auth                   | - type: auth                 |+
      | email: ann-<run>@example.com |   status: error              |
      | password: guess-1            |   error:                     |
      |                              |     code: AUTH_FAILED        |
      |                              |     message: >-              |
      |                              |       Authentication failed. |
      | type: auth                   | - type: auth                 |+
      | email: ann-<run>@example.com |   status: error              |
      | password: guess-2            |   error:                     |
      |                              |     code: REQUESTS_EXCEEDED  |
      |                              |     message: >-              |
      |                              |       Too many requests,     |
      |                              |       retry after 45s.       |
