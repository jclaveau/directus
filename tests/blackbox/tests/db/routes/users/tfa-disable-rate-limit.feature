Feature: An OTP guess on /users/me/tfa/disable spends the login budget

  - 199 A (CodeQL 114): a stolen session that guesses the OTP to drop the
    second factor gets 429 past the budget, as on /auth/reauthenticate.
  - The feature runs against an instance of its own, with
    RATE_LIMITER_AUTH_ENABLED true, RATE_LIMITER_AUTH_POINTS 2 and
    RATE_LIMITER_AUTH_BLOCK_DURATION 45. Every request comes from the same IP.
  - A Given states the database rows a scenario starts from. A request
    authenticates as the token it sends `as`. `<run>` stands for a value
    unique to the scenario, and any other `<name>` for a uuid of its own. A
    response cell states the keys it checks.

  Scenario: 199 A — the third wrong OTP is refused with 429
    Given the rows of directus_users:
      | id    | email                 | token     | tfa_secret       |
      | <ada> | ada-<run>@example.com | ada-<run> | JBSWY3DPEHPK3PXP |
    Then these requests get these responses:
      | request                     | response                        |
      | as: ada-<run>               | code: 400                       |+
      | method: POST                | body:                           |
      | path: /users/me/tfa/disable |   errors:                       |
      | payload:                    |     - message: >-               |
      |   otp: '000000'             |         Invalid payload.        |
      |                             |         "otp" is invalid.       |
      | as: ada-<run>               | code: 400                       |+
      | method: POST                |                                 |
      | path: /users/me/tfa/disable |                                 |
      | payload:                    |                                 |
      |   otp: '000001'             |                                 |
      | as: ada-<run>               | code: 429                       |+
      | method: POST                | headers:                        |
      | path: /users/me/tfa/disable |   retry-after: '45'             |
      | payload:                    | body:                           |
      |   otp: '000002'             |   errors:                       |
      |                             |     - message: >-               |
      |                             |         Too many requests,      |
      |                             |         retry after 45s.        |
      |                             |       extensions:               |
      |                             |         code: REQUESTS_EXCEEDED |
      |                             |         limit: 2                |
