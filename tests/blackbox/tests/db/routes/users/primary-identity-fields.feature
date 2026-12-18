Feature: A user's primary email and identifier are computed from their account

  - `primary_email` is the user's primary address, else the oldest, then the one
    of smaller id. `primary_identifier` is that address, else `<kind>:<value>`
    of the user's oldest identity, else null. Neither has a column: a read
    computes them from the emails and the identities its reader may read.
  - A request authenticates as the admin, or with the token its `as` cell
    holds. `<run>` stands for a value unique to the scenario, and any other
    `<name>` for a uuid of its own. A response cell states the keys it checks.

  Scenario: the primary address is the email
    Given the rows of directus_users:
      | id     |
      | <user> |
    And the rows of directus_user_emails:
      | id      | user   | address            | primary |
      | <own>   | <user> | own-<run>@x.test   | true    |
      | <added> | <user> | added-<run>@x.test | false   |
    Then these requests get these responses:
      | request                  | response                            |
      | method: GET              | code: 200                           |+
      | path: /users/<user>      | body:                               |
      | query:                   |   data:                             |
      |   fields:                |     primary_email: own-<run>@x.test |
      |     - primary_email      |     primary_identifier: >-          |
      |     - primary_identifier |       own-<run>@x.test              |

  Scenario: an account's address comes before its SSO identity
    Given the rows of directus_users:
      | id     |
      | <user> |
    And the rows of directus_user_emails:
      | id     | user   | address              | primary |
      | <mail> | <user> | octocat-<run>@x.test | false   |
    And the rows of directus_user_identities:
      | id    | user   | kind   | value         |
      | <sso> | <user> | github | octocat-<run> |
    Then these requests get these responses:
      | request                  | response                                |
      | method: GET              | code: 200                               |+
      | path: /users/<user>      | body:                                   |
      | query:                   |   data:                                 |
      |   fields:                |     primary_email: octocat-<run>@x.test |
      |     - primary_email      |     primary_identifier: >-              |
      |     - primary_identifier |       octocat-<run>@x.test              |

  Scenario: a user with an SSO identity and no address is named by it
    Given the rows of directus_users:
      | id     |
      | <user> |
    And the rows of directus_user_identities:
      | id    | user   | kind   | value         |
      | <sso> | <user> | github | octocat-<run> |
    Then these requests get these responses:
      | request                   | response                                       |
      | method: GET               | code: 200                                      |+
      | path: /users/<user>       | body:                                          |
      | query:                    |   data:                                        |
      |   fields:                 |     primary_email: null                        |
      |     - primary_email       |     primary_identifier: github:octocat-<run>   |
      |     - primary_identifier  |                                                |
      | method: GET               | code: 200                                      |+
      | path: /users              | body:                                          |
      | query:                    |   data:                                        |
      |   fields:                 |     - primary_email: null                      |
      |     - primary_email       |       primary_identifier: github:octocat-<run> |
      |     - primary_identifier  |                                                |
      |   filter[id][_eq]: <user> |                                                |

  Scenario: a read through an m2o to the user computes the same fields
    Given the rows of directus_users:
      | id     |
      | <user> |
    And the rows of directus_user_emails:
      | id     | user   | address              | primary |
      | <mail> | <user> | octocat-<run>@x.test | false   |
    And the rows of directus_user_identities:
      | id    | user   | kind   | value         |
      | <sso> | <user> | github | octocat-<run> |
    And the rows of directus_notifications:
      | recipient | subject      |
      | <user>    | notice-<run> |
    Then these requests get these responses:
      | request                            | response                       |
      | method: GET                        | code: 200                      |+
      | path: /notifications               | body:                          |
      | query:                             |   data:                        |
      |   fields:                          |     - recipient:               |
      |     - recipient.primary_email      |         primary_email: >-      |
      |     - recipient.primary_identifier |           octocat-<run>@x.test |
      |   filter[subject][_eq]: >-         |         primary_identifier: >- |
      |     notice-<run>                   |           octocat-<run>@x.test |

  Scenario: a reader who may read the rows of no SSO identity gets no identifier
    Given the rows of directus_users:
      | id          |
      | <sso-user>  |
      | <mail-user> |
    And the rows of directus_user_emails:
      | id     | user        | address          | primary |
      | <mail> | <mail-user> | ada-<run>@x.test | true    |
    And the rows of directus_user_identities:
      | id    | user       | kind   | value         |
      | <sso> | <sso-user> | github | octocat-<run> |
    And a user whose token is <reader-token> may read:
      | collection               | fields | permissions       |
      | directus_users           | '*'    | {}                |
      | directus_user_emails     | '*'    | {}                |
      | directus_user_identities | '*'    | kind: {_eq: saml} |
    Then these requests get these responses:
      | request                  | response                                 |
      | as: <reader-token>       | code: 200                                |+
      | method: GET              | body:                                    |
      | path: /users/<sso-user>  |   data:                                  |
      | query:                   |     primary_email: null                  |
      |   fields:                |     primary_identifier: null             |
      |     - primary_email      |                                          |
      |     - primary_identifier |                                          |
      | as: <reader-token>       | code: 200                                |+
      | method: GET              | body:                                    |
      | path: /users/<mail-user> |   data:                                  |
      | query:                   |     primary_email: ada-<run>@x.test      |
      |   fields:                |     primary_identifier: ada-<run>@x.test |
      |     - primary_email      |                                          |
      |     - primary_identifier |                                          |

  Scenario: a filter or a sort on a computed field is refused
    Then these requests get these responses:
      | request                          | response                         |
      | method: GET                      | code: 400                        |+
      | path: /users                     | body:                            |
      | query:                           |   errors:                        |
      |   fields: id                     |     - message: >-                |
      |   filter[primary_email][_eq]: >- |         Invalid query.           |
      |     ada-<run>@x.test             |         "primary_email" of       |
      |                                  |         "directus_users" is      |
      |                                  |         computed after the read, |
      |                                  |         so it can't be filtered, |
      |                                  |         sorted, grouped or       |
      |                                  |         aggregated.              |
      |                                  |       extensions:                |
      |                                  |         code: INVALID_QUERY      |
      | method: GET                      | code: 400                        |+
      | path: /users                     | body:                            |
      | query:                           |   errors:                        |
      |   fields: id                     |     - message: >-                |
      |   sort: -primary_email           |         Invalid query.           |
      |                                  |         "primary_email" of       |
      |                                  |         "directus_users" is      |
      |                                  |         computed after the read, |
      |                                  |         so it can't be filtered, |
      |                                  |         sorted, grouped or       |
      |                                  |         aggregated.              |
      |                                  |       extensions:                |
      |                                  |         code: INVALID_QUERY      |

  Scenario: a reader who may not read the users' emails is refused the computed fields
    Given the rows of directus_users:
      | id     |
      | <user> |
    And the rows of directus_user_emails:
      | id     | user   | address          | primary |
      | <mail> | <user> | ada-<run>@x.test | true    |
    And a user whose token is <reader-token> may read:
      | collection               | fields                                | permissions |
      | directus_users           | id,primary_email,primary_identifier   | {}          |
      | directus_user_emails     | '*'                                   | {}          |
      | directus_user_identities | '*'                                   | {}          |
    Then these requests get these responses:
      | request                  | response                                  |
      | as: <reader-token>       | code: 403                                 |+
      | method: GET              | body:                                     |
      | path: /users/<user>      |   errors:                                 |
      | query:                   |     - message: >-                         |
      |   fields:                |         You don't have permission to      |
      |     - primary_email      |         access field "primary_email" in   |
      |                          |         collection "directus_users" or it |
      |                          |         does not exist. Queried in root.  |
      |                          |       extensions:                         |
      |                          |         code: FORBIDDEN                   |

  Scenario: a reader who may not read the identities' value is refused the identifier
    Given the rows of directus_users:
      | id     |
      | <user> |
    And the rows of directus_user_emails:
      | id     | user   | address          | primary |
      | <mail> | <user> | ada-<run>@x.test | true    |
    And a user whose token is <reader-token> may read:
      | collection               | fields                       | permissions |
      | directus_users           | '*'                          | {}          |
      | directus_user_emails     | address,primary,date_created | {}          |
      | directus_user_identities | kind,date_created            | {}          |
    Then these requests get these responses:
      | request                  | response                                    |
      | as: <reader-token>       | code: 200                                   |+
      | method: GET              | body:                                       |
      | path: /users/<user>      |   data:                                     |
      | query:                   |     primary_email: ada-<run>@x.test         |
      |   fields:                |                                             |
      |     - primary_email      |                                             |
      | as: <reader-token>       | code: 403                                   |+
      | method: GET              | body:                                       |
      | path: /users/<user>      |   errors:                                   |
      | query:                   |     - message: >-                           |
      |   fields:                |         You don't have permission to access |
      |     - primary_identifier |         field "primary_identifier" in       |
      |                          |         collection "directus_users" or it   |
      |                          |         does not exist. Queried in root.    |
      |                          |       extensions:                           |
      |                          |         code: FORBIDDEN                     |

  Scenario: an app user with only an SSO identity reads their own identifier
    Given the rows of directus_policies:
      | id           | name      | app_access | admin_access |
      | <own-policy> | own-<run> | true       | false        |
    And the rows of directus_users:
      | id     | token       |
      | <user> | <own-token> |
    And the rows of directus_access:
      | id           | user   | policy       |
      | <own-access> | <user> | <own-policy> |
    And the rows of directus_user_identities:
      | id    | user   | kind   | value         |
      | <sso> | <user> | github | octocat-<run> |
    Then these requests get these responses:
      | request                  | response                   |
      | as: <own-token>          | code: 200                  |+
      | method: GET              | body:                      |
      | path: /users/me          |   data:                    |
      | query:                   |     primary_email: null    |
      |   fields:                |     primary_identifier: >- |
      |     - primary_email      |       github:octocat-<run> |
      |     - primary_identifier |                            |

  Scenario: a write of a computed field is refused
    Given the rows of directus_users:
      | id     |
      | <user> |
    And the rows of directus_user_emails:
      | id     | user   | address          | primary |
      | <mail> | <user> | ada-<run>@x.test | true    |
    Then these requests get these responses:
      | request                  | response                          |
      | method: PATCH            | code: 400                         |+
      | path: /users/<user>      | body:                             |
      | payload:                 |   errors:                         |
      |   primary_email: >-      |     - message: >-                 |
      |     eve-<run>@x.test     |         Invalid payload.          |
      |                          |         "primary_email" of        |
      |                          |         "directus_users" is       |
      |                          |         computed from the         |
      |                          |         addresses and the         |
      |                          |         identities: write those   |
      |                          |         instead.                  |
      | method: PATCH            | code: 400                         |+
      | path: /users/<user>      | body:                             |
      | payload:                 |   errors:                         |
      |   primary_identifier: >- |     - message: >-                 |
      |     eve-<run>@x.test     |         Invalid payload.          |
      |                          |         "primary_identifier" of   |
      |                          |         "directus_users" is       |
      |                          |         computed from the         |
      |                          |         addresses and the         |
      |                          |         identities: write those   |
      |                          |         instead.                  |
      | method: GET              | code: 200                         |+
      | path: /users/<user>      | body:                             |
      | query:                   |   data:                           |
      |   fields:                |     primary_email: >-             |
      |     - primary_email      |       ada-<run>@x.test            |

  Scenario: a permission filtering on a computed field is refused
    Given the rows of directus_users:
      | id     |
      | <user> |
    And a user whose token is <reader-token> may read:
      | collection     | fields | permissions                            |
      | directus_users | id     | primary_email: {_eq: ada-<run>@x.test} |
    Then these requests get these responses:
      | request            | response                         |
      | as: <reader-token> | code: 400                        |+
      | method: GET        | body:                            |
      | path: /users       |   errors:                        |
      | query:             |     - message: >-                |
      |   fields: id       |         Invalid query.           |
      |                    |         "primary_email" of       |
      |                    |         "directus_users" is      |
      |                    |         computed after the read, |
      |                    |         so it can't be filtered, |
      |                    |         sorted, grouped or       |
      |                    |         aggregated.              |
      |                    |       extensions:                |
      |                    |         code: INVALID_QUERY      |

  Scenario: the computed fields are read in one statement on each table
    Given the rows of directus_users:
      | id     |
      | <user> |
    And the rows of directus_user_emails:
      | id     | user   | address          | primary |
      | <mail> | <user> | ada-<run>@x.test | false   |
    And the rows of directus_user_identities:
      | id    | user   | kind   | value         |
      | <sso> | <user> | github | octocat-<run> |
    Then these requests get these responses:
      | request                  | response                            |
      | method: GET              | code: 200                           |+
      | path: /users/<user>      | body:                               |
      | query:                   |   data:                             |
      |   fields:                |     primary_email: ada-<run>@x.test |
      |     - primary_email      |     primary_identifier: >-          |
      |     - primary_identifier |       ada-<run>@x.test              |
    And on postgres the requests ran these statements:
      | request | table                    | select | insert | update | delete |
      | 1       | directus_access          | 2      | 0      | 0      | 0      |
      | 1       | directus_roles           | 1      | 0      | 0      | 0      |
      | 1       | directus_user_emails     | 1      | 0      | 0      | 0      |
      | 1       | directus_user_identities | 1      | 0      | 0      | 0      |
      | 1       | directus_users           | 2      | 0      | 0      | 0      |

  Scenario: a reader's wildcard leaves out the computed fields (104)
    Given the rows of directus_users:
      | id     |
      | <user> |
    And the rows of directus_user_emails:
      | id     | user   | address          | primary |
      | <mail> | <user> | ada-<run>@x.test | true    |
    And a user whose token is <reader-token> may read:
      | collection               | fields                              | permissions |
      | directus_users           | id,primary_email,primary_identifier | {}          |
      | directus_user_emails     | '*'                                 | {}          |
      | directus_user_identities | '*'                                 | {}          |
    Then these requests get these responses:
      | request             | response                                  |
      | as: <reader-token>  | code: 200                                 |+
      | method: GET         | body:                                     |
      | path: /users/<user> |   data:                                   |
      | query:              |     id: <user>                            |
      |   fields: '*'       |                                           |
      | as: <reader-token>  | code: 403                                 |+
      | method: GET         | body:                                     |
      | path: /users/<user> |   errors:                                 |
      | query:              |     - message: >-                         |
      |   fields:           |         You don't have permission to      |
      |     - primary_email |         access field "primary_email" in   |
      |                     |         collection "directus_users" or it |
      |                     |         does not exist. Queried in root.  |
      |                     |       extensions:                         |
      |                     |         code: FORBIDDEN                   |
