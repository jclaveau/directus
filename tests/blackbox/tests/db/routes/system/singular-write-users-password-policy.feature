Feature: A single user's password is checked against the password policy

  - The password policy is a setting every user shares: the feature puts it
    back as it found it once its scenarios ran.
  - A request authenticates as the admin. `<run>` stands for a value unique to
    the scenario. A response cell states the keys it checks.

  Scenario: a user created with a password the policy refuses is not written
    Given these requests are sent:
      | request                            | response  |
      | method: PATCH                      | code: 200 |+
      | path: /settings                    |           |
      | payload:                           |           |
      |   auth_password_policy: /^.{30,}$/ |           |
    Then these requests get these responses:
      | request                                    | response                         |
      | method: POST                               | code: 400                        |+
      | path: /users                               | body:                            |
      | payload:                                   |   errors:                        |
      |   first_name: short-<run>                  |     - message: >-                |
      |   emails:                                  |         Validation failed for    |
      |     - address: short-<run>@example.com     |         field "password". Value  |
      |   password: too-short                      |         doesn't have the correct |
      |                                            |         format.                  |
      | method: GET                                | code: 200                        |+
      | path: /users                               | body:                            |
      | query:                                     |   data: []                       |
      |   fields: id                               |                                  |
      |   filter[first_name][_eq]: short-<run>     |                                  |
      | method: POST                               | code: 200                        |+
      | path: /users                               | body:                            |
      | payload:                                   |   data:                          |
      |   first_name: long-<run>                   |     first_name: long-<run>       |
      |   emails:                                  |                                  |
      |     - address: long-<run>@example.com      |                                  |
      |   password: long-enough-to-pass-the-policy |                                  |
    And on postgres the requests ran these statements:
      | request | table                    | select | insert | update | delete |
      | 1       | directus_settings        | 1      | 0      | 0      | 0      |
      | 1       | directus_users           | 1      | 0      | 0      | 0      |
      | 3       | directus_access          | 1      | 0      | 0      | 0      |
      | 3       | directus_activity        | 0      | 2      | 0      | 0      |
      | 3       | directus_revisions       | 0      | 2      | 1      | 0      |
      | 3       | directus_settings        | 1      | 0      | 0      | 0      |
      | 3       | directus_user_emails     | 3      | 1      | 0      | 0      |
      | 3       | directus_user_identities | 1      | 0      | 0      | 0      |
      | 3       | directus_users           | 2      | 1      | 0      | 0      |

  Scenario: a user created with a held address and a refused password names the password
    Given these requests are sent:
      | request                            | response  |
      | method: PATCH                      | code: 200 |+
      | path: /settings                    |           |
      | payload:                           |           |
      |   auth_password_policy: /^.{30,}$/ |           |
    Then these requests get these responses:
      | request                          | response                         |
      | method: POST                     | code: 400                        |+
      | path: /users                     | body:                            |
      | payload:                         |   errors:                        |
      |   first_name: held-<run>         |     - message: >-                |
      |   emails:                        |         Validation failed for    |
      |     - address: admin@example.com |         field "password". Value  |
      |   password: too-short            |         doesn't have the correct |
      |                                  |         format.                  |

  Scenario: a batch creating a user with an empty password is checked like a single create
    Given these requests are sent:
      | request                            | response  |
      | method: PATCH                      | code: 200 |+
      | path: /settings                    |           |
      | payload:                           |           |
      |   auth_password_policy: /^.{30,}$/ |           |
    Then these requests get these responses:
      | request                                  | response                         |
      | method: POST                             | code: 400                        |+
      | path: /users                             | body:                            |
      | payload:                                 |   errors:                        |
      |   - first_name: empty-<run>              |     - message: >-                |
      |     emails:                              |         Validation failed for    |
      |       - address: empty-<run>@example.com |         field "password". Value  |
      |     password: ''                         |         doesn't have the correct |
      |                                          |         format.                  |
      | method: GET                              | code: 200                        |+
      | path: /users                             | body:                            |
      | query:                                   |   data: []                       |
      |   fields: id                             |                                  |
      |   filter[first_name][_eq]: empty-<run>   |                                  |
    And on postgres the requests ran these statements:
      | request | table             | select | insert | update | delete |
      | 1       | directus_settings | 1      | 0      | 0      | 0      |
      | 1       | directus_users    | 1      | 0      | 0      | 0      |

  Scenario: a reset to a password the policy refuses leaves the token usable
    Given these requests are sent:
      | request                          | response  |
      | method: PATCH                    | code: 200 |+
      | path: /settings                  |           |
      | payload:                         |           |
      |   auth_password_policy: ^.{30,}$ |           |
    And the rows of directus_users:
      | id     | password                                                              |
      | <user> | $argon2id$v=19$m=1024,p=1,t=1$BcPsdrIsNpFpkpLtDh95FA$PyzvmEPs65/hmc0s |
    And the rows of directus_user_emails:
      | id           | user   | address                 |
      | <user-email> | <user> | reset-<run>@example.com |
    And the rows of directus_user_identities:
      | id           | user   | kind      | value                   | email        |
      | <user-proof> | <user> | mail-link | reset-<run>@example.com | <user-email> |
    Then these requests get these responses:
      | request                                    | response                         |
      | method: POST                               | code: 400                        |+
      | path: /auth/password/reset                 | body:                            |
      | payload:                                   |   errors:                        |
      |   token: !jwt                              |     - message: >-                |
      |     email: reset-<run>@example.com         |         Validation failed for    |
      |     scope: password-reset                  |         field "password". Value  |
      |     hash: 570182ad                         |         doesn't have the correct |
      |   password: too-short                      |         format.                  |
      | method: POST                               | code: 204                        |+
      | path: /auth/password/reset                 |                                  |
      | payload:                                   |                                  |
      |   token: !jwt                              |                                  |
      |     email: reset-<run>@example.com         |                                  |
      |     scope: password-reset                  |                                  |
      |     hash: 570182ad                         |                                  |
      |   password: long-enough-to-pass-the-policy |                                  |
    And on postgres the requests ran these statements:
      | request | table                    | select | insert | update | delete |
      | 1       | directus_settings        | 2      | 0      | 0      | 0      |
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

