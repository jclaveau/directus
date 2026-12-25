Feature: A refused cookie-mode refresh answers a 4xx with a Directus errors body

  - The SDK keeps its stored session unless /auth/refresh answers a 4xx, but
    408 and 429, with a Directus errors body: these pin that every refusal of
    a cookie-mode refresh is one, and that a fresh cookie is not refused.
  - A request authenticates as the admin, unless it names the token it sends
    `as`; `remember_session: name` keeps the refresh token a cookie-mode login
    answered, which `<name>` stands for afterwards. `<run>` stands for a value
    unique to the scenario. A response cell states the keys it checks.

  Scenario: a fresh refresh cookie gets a new session
    Given these requests are sent:
      | request                                    | response  |
      | method: POST                               | code: 200 |+
      | path: /users                               |           |
      | payload:                                   |           |
      |   emails:                                  |           |
      |     - address: refresher-<run>@example.com |           |
      |   password: refresher-password             |           |
      | as: public                                 | code: 200 |+
      | method: POST                               |           |
      | path: /auth/login/email                    |           |
      | payload:                                   |           |
      |   email: refresher-<run>@example.com       |           |
      |   password: refresher-password             |           |
      |   mode: cookie                             |           |
      | remember_session: first-refresh            |           |
    Then these requests get these responses:
      | request                                    | response                |
      | as: public                                 | code: 200               |+
      | method: POST                               | body:                   |
      | path: /auth/refresh                        |   data:                 |
      | headers:                                   |     expires: 2160000000 |
      |   Cookie: >-                               |                         |
      |     directus_refresh_token=<first-refresh> |                         |
      | payload:                                   |                         |
      |   mode: cookie                             |                         |

  Scenario: a refresh with no cookie is refused
    Then these requests get these responses:
      | request             | response                             |
      | as: public          | code: 400                            |+
      | method: POST        | body:                                |
      | path: /auth/refresh |   errors:                            |
      | payload:            |     - message: >-                    |
      |   mode: cookie      |         Invalid payload. The refresh |
      |                     |         token is required in either  |
      |                     |         the payload or cookie.       |
      |                     |       extensions:                    |
      |                     |         code: INVALID_PAYLOAD        |

  Scenario: an unknown refresh cookie is refused
    Then these requests get these responses:
      | request                                  | response                          |
      | as: public                               | code: 401                         |+
      | method: POST                             | body:                             |
      | path: /auth/refresh                      |   errors:                         |
      | headers:                                 |     - message: >-                 |
      |   Cookie: >-                             |         Invalid user credentials. |
      |     directus_refresh_token=unknown-token |       extensions:                 |
      | payload:                                 |         code: INVALID_CREDENTIALS |
      |   mode: cookie                           |                                   |

  Scenario: a refresh cookie the server rotated is refused
    Given these requests are sent:
      | request                                    | response  |
      | method: POST                               | code: 200 |+
      | path: /users                               |           |
      | payload:                                   |           |
      |   emails:                                  |           |
      |     - address: refresher-<run>@example.com |           |
      |   password: refresher-password             |           |
      | as: public                                 | code: 200 |+
      | method: POST                               |           |
      | path: /auth/login/email                    |           |
      | payload:                                   |           |
      |   email: refresher-<run>@example.com       |           |
      |   password: refresher-password             |           |
      |   mode: cookie                             |           |
      | remember_session: first-refresh            |           |
      | as: public                                 | code: 200 |+
      | method: POST                               |           |
      | path: /auth/refresh                        |           |
      | headers:                                   |           |
      |   Cookie: >-                               |           |
      |     directus_refresh_token=<first-refresh> |           |
      | payload:                                   |           |
      |   mode: cookie                             |           |
    Then these requests get these responses:
      | request                                    | response                          |
      | as: public                                 | code: 401                         |+
      | method: POST                               | body:                             |
      | path: /auth/refresh                        |   errors:                         |
      | headers:                                   |     - message: >-                 |
      |   Cookie: >-                               |         Invalid user credentials. |
      |     directus_refresh_token=<first-refresh> |       extensions:                 |
      | payload:                                   |         code: INVALID_CREDENTIALS |
      |   mode: cookie                             |                                   |

  Scenario: a refresh cookie a logout ended is refused
    Given these requests are sent:
      | request                                    | response  |
      | method: POST                               | code: 200 |+
      | path: /users                               |           |
      | payload:                                   |           |
      |   emails:                                  |           |
      |     - address: refresher-<run>@example.com |           |
      |   password: refresher-password             |           |
      | as: public                                 | code: 200 |+
      | method: POST                               |           |
      | path: /auth/login/email                    |           |
      | payload:                                   |           |
      |   email: refresher-<run>@example.com       |           |
      |   password: refresher-password             |           |
      |   mode: cookie                             |           |
      | remember_session: first-refresh            |           |
      | as: public                                 | code: 204 |+
      | method: POST                               |           |
      | path: /auth/logout                         |           |
      | headers:                                   |           |
      |   Cookie: >-                               |           |
      |     directus_refresh_token=<first-refresh> |           |
      | payload:                                   |           |
      |   mode: cookie                             |           |
    Then these requests get these responses:
      | request                                    | response                          |
      | as: public                                 | code: 401                         |+
      | method: POST                               | body:                             |
      | path: /auth/refresh                        |   errors:                         |
      | headers:                                   |     - message: >-                 |
      |   Cookie: >-                               |         Invalid user credentials. |
      |     directus_refresh_token=<first-refresh> |       extensions:                 |
      | payload:                                   |         code: INVALID_CREDENTIALS |
      |   mode: cookie                             |                                   |
