Feature: An IP past its sso or registration budget gets 429

  - An instance starts from the shared environment, which lists
    AUTH_PROVIDERS "email,saml" and turns RATE_LIMITER_AUTH_ENABLED and
    RATE_LIMITER_REGISTRATION_ENABLED off. The variables a scenario lists
    override it.
  - The provider "corp" is an oauth2 provider whose URLs no server answers:
    its start redirects to its authorize URL, its callback without a flow
    cookie to the login page.
  - Every request comes from the same IP and authenticates as nobody. A
    BLOCK_DURATION blocks the IP from its first request past the budget, so
    the 429 retries after that duration whatever the time the requests took.
  - A request cell's "cookies: saml flow: register" posts the flow cookie
    that GET /users/register/saml?redirect=/admin/login sets, with the
    RelayState of its redirect and no SAMLResponse: the ACS refuses that
    answer and redirects to /admin/login.
  - A response cell states the keys it checks: code, headers and body.

  Scenario: the sso request past the auth budget gets 429, whatever its provider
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
      | request                                  | response                        |
      | method: GET                              | code: 302                       |+
      | path: /auth/login/corp                   |                                 |
      | method: GET                              | code: 302                       |+
      | path: /auth/login/saml                   |                                 |
      | method: GET                              | code: 429                       |+
      | path: /users/me/identities/corp/callback | headers:                        |
      |                                          |   retry-after: '45'             |
      |                                          | body:                           |
      |                                          |   errors:                       |
      |                                          |     - message: >-               |
      |                                          |         Too many requests,      |
      |                                          |         retry after 45s.        |
      |                                          |       extensions:               |
      |                                          |         code: REQUESTS_EXCEEDED |
      |                                          |         limit: 2                |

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
