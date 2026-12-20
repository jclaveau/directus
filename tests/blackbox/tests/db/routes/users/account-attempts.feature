Feature: An account gets a count of attempts outside its login

  - The password checks outside the login (POST /auth/reauthenticate,
    /users/me/tfa/generate and /enable, /users/me/emails/verify) count per
    account, whatever the IP. Past auth_login_attempts a check gets 429,
    the right password included, until ACCOUNT_ATTEMPTS_WINDOW ends.
  - The feature runs against an instance of its own, with
    ACCOUNT_ATTEMPTS_WINDOW 1h. Each scenario sets auth_login_attempts to 2, a
    setting every instance shares: the feature puts it back once its scenarios
    ran.
  - A Given states the database rows a scenario starts from. A request
    authenticates as the admin, or as the token it sends `as`. `<run>` stands
    for a value unique to the scenario, and any other `<name>` for a uuid of
    its own but `<first-password-hash>`, the Argon2 hash of `first-password`.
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
