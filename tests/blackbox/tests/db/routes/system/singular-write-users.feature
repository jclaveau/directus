Feature: A single user is checked as it is created

  - A request authenticates as the admin. `<run>` stands for a value unique to
    the scenario. A response cell states the keys it checks.

  Scenario: a user created with an invalid email is refused and not written
    Then these requests get these responses:
      | request                             | response                     |
      | method: POST                        | code: 400                    |+
      | path: /users                        | body:                        |
      | payload:                            |   errors:                    |
      |   first_name: sw-<run>              |     - message: >-            |
      |   password: user-password           |         Validation failed    |
      |   identities:                       |         for field "value".   |
      |     - kind: email                   |         Value has to be a    |
      |       value: not-an-email           |         valid email address. |
      | method: GET                         | code: 200                    |+
      | path: /users                        | body:                        |
      | query:                              |   data: []                   |
      |   fields: id                        |                              |
      |   filter[first_name][_eq]: sw-<run> |                              |
    And on postgres the requests ran these statements:
      | request | table             | select | insert | update | delete |
      | 1       | directus_settings | 1      | 0      | 0      | 0      |
      | 1       | directus_users    | 1      | 1      | 0      | 0      |

  Scenario: a user created with an email already taken is refused
    Given these requests are sent:
      | request                              | response  |
      | method: POST                         | code: 200 |+
      | path: /users                         |           |
      | payload:                             |           |
      |   first_name: first-<run>            |           |
      |   password: user-password            |           |
      |   identities:                        |           |
      |     - kind: email                    |           |
      |       value: taken-<run>@example.com |           |
    Then these requests get these responses:
      | request                                 | response                            |
      | method: POST                            | code: 400                           |+
      | path: /users                            | body:                               |
      | payload:                                |   errors:                           |
      |   first_name: second-<run>              |     - message: >-                   |
      |   password: user-password               |         Value                       |
      |   identities:                           |         "[taken-<run>@example.com]" |
      |     - kind: email                       |         for field "value" in        |
      |       value: TAKEN-<run>@example.com    |         collection                  |
      |                                         |         "directus_user_identities"  |
      |                                         |         has to be unique.           |
      | method: GET                             | code: 200                           |+
      | path: /users                            | body:                               |
      | query:                                  |   data: []                          |
      |   fields: id                            |                                     |
      |   filter[first_name][_eq]: second-<run> |                                     |
    And on postgres the requests ran these statements:
      | request | table                    | select | insert | update | delete |
      | 1       | directus_settings        | 1      | 0      | 0      | 0      |
      | 1       | directus_user_identities | 1      | 0      | 0      | 0      |
      | 1       | directus_users           | 1      | 1      | 0      | 0      |

  Scenario: a user created with no identity is refused and not written
    Then these requests get these responses:
      | request                               | response                              |
      | method: POST                          | code: 400                             |+
      | path: /users                          | body:                                 |
      | payload:                              |   errors:                             |
      |   first_name: bare-<run>              |     - message: >-                     |
      |                                       |         Invalid payload. A user needs |
      |                                       |         an identity.                  |
      | method: GET                           | code: 200                             |+
      | path: /users                          | body:                                 |
      | query:                                |   data: []                            |
      |   fields: id                          |                                       |
      |   filter[first_name][_eq]: bare-<run> |                                       |
