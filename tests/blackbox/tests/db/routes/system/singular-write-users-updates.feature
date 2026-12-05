Feature: Users are updated by query, by themselves and in their sessions

  - `!totp <secret>` stands for the one-time password an authenticator app
    shows for that secret now.
  - A request authenticates as the admin, or with the token its `as` cell
    holds. `<run>` stands for a value unique to the scenario, and any other
    `<name>` for a uuid of its own, or for the session token a
    `remember_session: name` row stored. A response cell states the keys it
    checks.

  Scenario: users matched by a query take the update
    Given these requests are sent:
      | request                                 | response  |
      | method: POST                            | code: 200 |+
      | path: /users                            |           |
      | payload:                                |           |
      |   - password: user-password             |           |
      |     identities:                         |           |
      |       - kind: email                     |           |
      |         value: first-<run>@example.com  |           |
      |     first_name: queried-<run>           |           |
      |     status: draft                       |           |
      |   - password: user-password             |           |
      |     identities:                         |           |
      |       - kind: email                     |           |
      |         value: second-<run>@example.com |           |
      |     first_name: queried-<run>           |           |
      |     status: draft                       |           |
    Then these requests get these responses:
      | request                    | response                  |
      | method: PATCH              | code: 200                 |+
      | path: /users               | body:                     |
      | payload:                   |   data:                   |
      |   query:                   |     - last_name: by-query |
      |     filter:                |     - last_name: by-query |
      |       first_name:          |                           |
      |         _eq: queried-<run> |                           |
      |   data:                    |                           |
      |     last_name: by-query    |                           |
    And on postgres the requests ran these statements:
      | request | table                    | select | insert | update | delete |
      | 1       | directus_access          | 2      | 0      | 0      | 0      |
      | 1       | directus_activity        | 0      | 1      | 0      | 0      |
      | 1       | directus_revisions       | 0      | 1      | 0      | 0      |
      | 1       | directus_user_identities | 2      | 0      | 0      | 0      |
      | 1       | directus_users           | 4      | 0      | 1      | 0      |

  Scenario: users created together with one email twice are refused
    Then these requests get these responses:
      | request                                | response                            |
      | method: POST                           | code: 400                           |+
      | path: /users                           | body:                               |
      | payload:                               |   errors:                           |
      |   - password: user-password            |     - message: >-                   |
      |     identities:                        |         Value                       |
      |       - kind: email                    |         "[twice-<run>@example.com]" |
      |         value: Twice-<run>@example.com |         for field "value" in        |
      |   - password: user-password            |         collection                  |
      |     identities:                        |         "directus_user_identities"  |
      |       - kind: email                    |         has to be unique.           |
      |         value: twice-<run>@example.com |                                     |
    And on postgres the requests ran these statements:
      | request | table             | select | insert | update | delete |
      | 1       | directus_settings | 1      | 0      | 0      | 0      |
      | 1       | directus_users    | 1      | 1      | 0      | 0      |

  Scenario: an admin updates their own name and two-factor secret
    Given these requests are sent:
      | request                             | response  |
      | method: POST                        | code: 200 |+
      | path: /policies                     |           |
      | payload:                            |           |
      |   id: <self-policy>                 |           |
      |   name: self-<run>                  |           |
      |   app_access: true                  |           |
      |   admin_access: true                |           |
      | method: POST                        | code: 200 |+
      | path: /users                        |           |
      | payload:                            |           |
      |   id: <self-user>                   |           |
      |   password: user-password           |           |
      |   identities:                       |           |
      |     - kind: email                   |           |
      |       value: self-<run>@example.com |           |
      |   token: <self-token>               |           |
      |   policies:                         |           |
      |     - policy: <self-policy>         |           |
    Then these requests get these responses:
      | request                              | response                     |
      | as: <self-token>                     | code: 200                    |+
      | method: POST                         | body:                        |
      | path: /graphql/system                |   data:                      |
      | payload:                             |     update_users_me:         |
      |   query: >-                          |       last_name: graphql     |
      |     mutation {                       |                              |
      |     update_users_me(data: {          |                              |
      |     last_name: "graphql" })          |                              |
      |     { last_name } }                  |                              |
      | as: <self-token>                     | code: 204                    |+
      | method: POST                         |                              |
      | path: /users/me/tfa/enable           |                              |
      | payload:                             |                              |
      |   secret: JBSWY3DPEHPK3PXP           |                              |
      |   otp: !totp JBSWY3DPEHPK3PXP        |                              |
      | method: GET                          | code: 200                    |+
      | path: /users/<self-user>             | body:                        |
      | query:                               |   data:                      |
      |   fields: tfa_secret                 |     tfa_secret: '**********' |
      | method: POST                         | code: 204                    |+
      | path: /users/<self-user>/tfa/disable |                              |
      | method: GET                          | code: 200                    |+
      | path: /users/<self-user>             | body:                        |
      | query:                               |   data:                      |
      |   fields: tfa_secret                 |     tfa_secret: null         |
    And on postgres the requests ran these statements:
      | request | table                    | select | insert | update | delete | with |
      | 1       | directus_access          | 3      | 0      | 0      | 0      | 0    |
      | 1       | directus_activity        | 0      | 1      | 0      | 0      | 0    |
      | 1       | directus_collections     | 1      | 0      | 0      | 0      | 0    |
      | 1       | directus_fields          | 1      | 0      | 0      | 0      | 0    |
      | 1       | directus_relations       | 1      | 0      | 0      | 0      | 0    |
      | 1       | directus_revisions       | 0      | 1      | 0      | 0      | 0    |
      | 1       | directus_user_identities | 1      | 0      | 0      | 0      | 0    |
      | 1       | directus_users           | 3      | 0      | 1      | 0      | 0    |
      | 1       | geometry_columns         | 0      | 0      | 0      | 0      | 1    |
      | 1       | information_schema       | 1      | 0      | 0      | 0      | 0    |
      | 1       | pg_constraint            | 1      | 0      | 0      | 0      | 0    |
      | 1       | pg_index                 | 2      | 0      | 0      | 0      | 0    |
      | 1       | pg_proc                  | 1      | 0      | 0      | 0      | 0    |
      | 2       | directus_access          | 1      | 0      | 0      | 0      | 0    |
      | 2       | directus_activity        | 0      | 1      | 0      | 0      | 0    |
      | 2       | directus_revisions       | 0      | 1      | 0      | 0      | 0    |
      | 2       | directus_user_identities | 1      | 0      | 0      | 0      | 0    |
      | 2       | directus_users           | 3      | 0      | 1      | 0      | 0    |
      | 4       | directus_access          | 1      | 0      | 0      | 0      | 0    |
      | 4       | directus_activity        | 0      | 1      | 0      | 0      | 0    |
      | 4       | directus_revisions       | 0      | 1      | 0      | 0      | 0    |
      | 4       | directus_user_identities | 1      | 0      | 0      | 0      | 0    |
      | 4       | directus_users           | 2      | 0      | 1      | 0      | 0    |

  Scenario: a users write naming a provider, an identifier or an email is refused
    Given these requests are sent:
      | request                                | response  |
      | method: POST                           | code: 200 |+
      | path: /policies                        |           |
      | payload:                               |           |
      |   id: <limited-policy>                 |           |
      |   name: limited-<run>                  |           |
      |   app_access: false                    |           |
      |   admin_access: false                  |           |
      | method: POST                           | code: 200 |+
      | path: /permissions                     |           |
      | payload:                               |           |
      |   policy: <limited-policy>             |           |
      |   collection: directus_users           |           |
      |   action: update                       |           |
      |   fields:                              |           |
      |     - '*'                              |           |
      | method: POST                           | code: 200 |+
      | path: /users                           |           |
      | payload:                               |           |
      |   id: <limited-user>                   |           |
      |   password: user-password              |           |
      |   identities:                          |           |
      |     - kind: email                      |           |
      |       value: limited-<run>@example.com |           |
      |   token: <limited-token>               |           |
      |   policies:                            |           |
      |     - policy: <limited-policy>         |           |
    Then these requests get these responses:
      | request                          | response                            |
      | as: <limited-token>              | code: 403                           |+
      | method: PATCH                    | body:                               |
      | path: /users/me                  |   errors:                           |
      | payload:                         |     - message: >-                   |
      |   provider: email                |         You don't have permission   |
      |                                  |         to access field "provider"  |
      |                                  |         in collection               |
      |                                  |         "directus_users" or it does |
      |                                  |         not exist. Queried in root. |
      | method: PATCH                    | code: 400                           |+
      | path: /users/<limited-user>      | body:                               |
      | payload:                         |   errors:                           |
      |   provider: sso-<run>            |     - message: >-                   |
      |                                  |         Invalid payload. Users have |
      |                                  |         no "provider" field: write  |
      |                                  |         the identity itself.        |
      | method: PATCH                    | code: 400                           |+
      | path: /users/<limited-user>      | body:                               |
      | payload:                         |   errors:                           |
      |   external_identifier: ext-<run> |     - message: >-                   |
      |                                  |         Invalid payload. Users have |
      |                                  |         no "external_identifier"    |
      |                                  |         field: write the identity   |
      |                                  |         itself.                     |
      | method: PATCH                    | code: 400                           |+
      | path: /users/<limited-user>      | body:                               |
      | payload:                         |   errors:                           |
      |   email: other-<run>@example.com |     - message: >-                   |
      |                                  |         Invalid payload. Users have |
      |                                  |         no "email" field: write the |
      |                                  |         identity itself.            |
      | method: GET                      | code: 200                           |+
      | path: /users/<limited-user>      | body:                               |
      | query:                           |   data:                             |
      |   fields:                        |     identities:                     |
      |     - identities.kind            |       - kind: email                 |
      |     - identities.value           |         value: >-                   |
      |                                  |           limited-<run>@example.com |
      | method: PATCH                    | code: 400                           |+
      | path: /users                     | body:                               |
      | payload:                         |   errors:                           |
      |   keys:                          |     - message: >-                   |
      |     - <limited-user>             |         Invalid payload. You can't  |
      |     - <limited-user>             |         change the "tfa_secret"     |
      |   data:                          |         value manually.             |
      |     tfa_secret: JBSWY3DPEHPK3PXP |                                     |

  Scenario: a password change ends every other session of the user
    Given these requests are sent:
      | request                                | response  |
      | method: POST                           | code: 200 |+
      | path: /policies                        |           |
      | payload:                               |           |
      |   id: <session-policy>                 |           |
      |   name: session-<run>                  |           |
      |   app_access: true                     |           |
      |   admin_access: true                   |           |
      | method: POST                           | code: 200 |+
      | path: /users                           |           |
      | payload:                               |           |
      |   id: <session-user>                   |           |
      |   identities:                          |           |
      |     - kind: email                      |           |
      |       value: session-<run>@example.com |           |
      |   password: first-password             |           |
      |   policies:                            |           |
      |     - policy: <session-policy>         |           |
      | method: POST                           | code: 200 |+
      | path: /auth/login/email                |           |
      | payload:                               |           |
      |   email: session-<run>@example.com     |           |
      |   password: first-password             |           |
      |   mode: session                        |           |
      | remember_session: kept-session         |           |
      | method: POST                           | code: 200 |+
      | path: /auth/login/email                |           |
      | payload:                               |           |
      |   email: session-<run>@example.com     |           |
      |   password: first-password             |           |
      |   mode: session                        |           |
      | remember_session: other-session        |           |
    Then these requests get these responses:
      | request                          | response                               |
      | as: <kept-session>               | code: 200                              |+
      | method: PATCH                    |                                        |
      | path: /users/me                  |                                        |
      | payload:                         |                                        |
      |   password: second-password      |                                        |
      | as: <other-session>              | code: 401                              |+
      | method: GET                      | body:                                  |
      | path: /users/me                  |   errors:                              |
      |                                  |     - message: >-                      |
      |                                  |         Invalid user credentials.      |
      | as: <kept-session>               | code: 200                              |+
      | method: GET                      | body:                                  |
      | path: /users/me                  |   data:                                |
      | query:                           |     identities:                        |
      |   fields: identities.value       |       - value: session-<run>@example.com |
      | method: PATCH                    | code: 200                              |+
      | path: /users/<session-user>      | body:                                  |
      | payload:                         |   data:                                |
      |   status: suspended              |     status: suspended                  |
      | method: PATCH                    | code: 200                              |+
      | path: /users/<session-user>      | body:                                  |
      | payload:                         |   data:                                |
      |   status: active                 |     status: active                     |
      | as: <kept-session>               | code: 401                              |+
      | method: GET                      | body:                                  |
      | path: /users/me                  |   errors:                              |
      |                                  |     - message: >-                      |
      |                                  |         Invalid user credentials.      |
    And on postgres the requests ran these statements:
      | request | table                    | select | insert | update | delete |
      | 1       | directus_access          | 2      | 0      | 0      | 0      |
      | 1       | directus_activity        | 0      | 1      | 0      | 0      |
      | 1       | directus_revisions       | 0      | 1      | 0      | 0      |
      | 1       | directus_sessions        | 1      | 0      | 0      | 1      |
      | 1       | directus_settings        | 1      | 0      | 0      | 0      |
      | 1       | directus_user_identities | 2      | 0      | 0      | 0      |
      | 1       | directus_users           | 2      | 0      | 1      | 0      |
      | 4       | directus_access          | 3      | 0      | 0      | 0      |
      | 4       | directus_activity        | 0      | 1      | 0      | 0      |
      | 4       | directus_revisions       | 0      | 1      | 0      | 0      |
      | 4       | directus_roles           | 1      | 0      | 0      | 0      |
      | 4       | directus_sessions        | 0      | 0      | 0      | 1      |
      | 4       | directus_user_identities | 2      | 0      | 0      | 0      |
      | 4       | directus_users           | 4      | 0      | 1      | 0      |
      | 5       | directus_access          | 2      | 0      | 0      | 0      |
      | 5       | directus_activity        | 0      | 1      | 0      | 0      |
      | 5       | directus_revisions       | 0      | 1      | 0      | 0      |
      | 5       | directus_user_identities | 2      | 0      | 0      | 0      |
      | 5       | directus_users           | 3      | 0      | 1      | 0      |

  Scenario: an identity is added beside the user's, never rewritten
    Given the rows of directus_policies:
      | id           | name      | app_access | admin_access |
      | <own-policy> | own-<run> | false      | false        |
    And the rows of directus_permissions:
      | policy       | collection     | action | fields   |
      | <own-policy> | directus_users | update | password |
      | <own-policy> | directus_users | read   | id       |
    And the rows of directus_users:
      | id         | token       |
      | <own-user> | <own-token> |
    And the rows of directus_access:
      | id           | user       | policy       |
      | <own-access> | <own-user> | <own-policy> |
    And the rows of directus_user_identities:
      | id             | user       | kind  | value                 | primary |
      | <own-identity> | <own-user> | email | own-<run>@example.com | true    |
    Then these requests get these responses:
      | request                               | response                             |
      | as: <own-token>                       | code: 400                            |+
      | method: PATCH                         | body:                                |
      | path: >-                              |   errors:                            |
      |   /users/me/identities/<own-identity> |     - message: >-                    |
      | payload:                              |         Invalid payload. You can't   |
      |   value: renamed-<run>@example.com    |         change the "value" value     |
      |                                       |         manually.                    |
      | as: <own-token>                       | code: 400                            |+
      | method: POST                          | body:                                |
      | path: /users/me/identities            |   errors:                            |
      | payload:                              |     - message: >-                    |
      |   kind: email                         |         Invalid payload. An identity |
      |   value: added-<run>@example.com      |         takes no password: PATCH     |
      |   password: added-password            |         /users/me sets it.           |
      | as: <own-token>                       | code: 200                            |+
      | method: POST                          |                                      |
      | path: /users/me/identities            |                                      |
      | payload:                              |                                      |
      |   kind: email                         |                                      |
      |   value: added-<run>@example.com      |                                      |
      | method: POST                          | code: 401                            |+
      | path: /auth/login/email               | body:                                |
      | payload:                              |   errors:                            |
      |   email: own-<run>@example.com        |     - message: >-                    |
      |   password: added-password            |         Invalid user credentials.    |
      | as: <own-token>                       | code: 200                            |+
      | method: PATCH                         |                                      |
      | path: /users/me                       |                                      |
      | payload:                              |                                      |
      |   password: added-password            |                                      |
      | method: POST                          | code: 200                            |+
      | path: /auth/login/email               |                                      |
      | payload:                              |                                      |
      |   email: own-<run>@example.com        |                                      |
      |   password: added-password            |                                      |
      | method: POST                          | code: 401                            |+
      | path: /auth/login/email               | body:                                |
      | payload:                              |   errors:                            |
      |   email: added-<run>@example.com      |     - message: >-                    |
      |   password: added-password            |         Invalid user credentials.    |
      | method: GET                           | code: 200                            |+
      | path: /users/<own-user>               | body:                                |
      | query:                                |   data:                              |
      |   fields:                             |     identities:                      |
      |     - identities.id                   |     - value: added-<run>@example.com |
      |     - identities.value                |       verified: false                |
      |     - identities.verified             |       primary: false                 |
      |     - identities.primary              |     - id: <own-identity>             |
      |   deep:                               |       value: own-<run>@example.com   |
      |     identities:                       |       verified: false                |
      |       _sort: value                    |       primary: true                  |


  Scenario: an email identity is verified by the token mailed to it
    Given the rows of directus_users:
      | id           | token         |
      | <own-user>   | <own-token>   |
      | <other-user> | <other-token> |
    And the rows of directus_user_identities:
      | id      | user         | kind      | value                   | primary |
      | <own>   | <own-user>   | email     | own-<run>@example.com   | true    |
      | <added> | <own-user>   | email     | added-<run>@example.com | false   |
      | <sso>   | <own-user>   | mockoauth | subject-<run>           | false   |
      | <other> | <other-user> | email     | other-<run>@example.com | true    |
    Then these requests get these responses:
      | request                               | response                              |
      | as: public                            | code: 401                             |+
      | method: POST                          | body:                                 |
      | path: >-                              |   errors:                             |
      |   /users/me/identities/<added>/verify |     - message: >-                     |
      |                                       |         Invalid user credentials.     |
      | as: <own-token>                       | code: 403                             |+
      | method: POST                          | body:                                 |
      | path: >-                              |   errors:                             |
      |   /users/me/identities/<other>/verify |     - message: >-                     |
      |                                       |         The identity "<other>"        |
      |                                       |         isn't one of the account's    |
      | as: <own-token>                       | code: 400                             |+
      | method: POST                          | body:                                 |
      | path: >-                              |   errors:                             |
      |   /users/me/identities/<sso>/verify   |     - message: >-                     |
      |                                       |         Invalid payload. The identity |
      |                                       |         "<sso>" has no address        |
      |                                       |         to verify.                    |
      | as: <own-token>                       | code: 204                             |+
      | method: POST                          |                                       |
      | path: >-                              |                                       |
      |   /users/me/identities/<added>/verify |                                       |
      | method: GET                           | code: 403                             |+
      | path: /users/identities/verify-email  | body:                                 |
      | query:                                |   errors:                             |
      |   token: !jwt                         |     - message: >-                     |
      |     identity: <added>                 |         Not an identity verification  |
      |     scope: password-reset             |         token                         |
      | method: GET                           | code: 400                             |+
      | path: /users/identities/verify-email  | body:                                 |
      | query:                                |   errors:                             |
      |   token: !jwt                         |     - message: >-                     |
      |     identity: <sso>                   |         Invalid payload. Invalid      |
      |     scope: identity-verification      |         verification code.            |
      | method: GET                           | code: 403                             |+
      | path: /users/identities/verify-email  | body:                                 |
      | query:                                |   errors:                             |
      |   token:                              |     - message: Invalid token.         |
      |     - first-token                     |                                       |
      |     - second-token                    |                                       |
      | method: GET                           | code: 204                             |+
      | path: /users/identities/verify-email  |                                       |
      | query:                                |                                       |
      |   token: !jwt                         |                                       |
      |     identity: <added>                 |                                       |
      |     scope: identity-verification      |                                       |
      | as: <own-token>                       | code: 400                             |+
      | method: POST                          | body:                                 |
      | path: >-                              |   errors:                             |
      |   /users/me/identities/<added>/verify |     - message: >-                     |
      |                                       |         Invalid payload. The identity |
      |                                       |         "<added>" is verified         |
      |                                       |         already.                      |
      | method: GET                           | code: 200                             |+
      | path: /users/<own-user>               | body:                                 |
      | query:                                |   data:                               |
      |   fields:                             |     identities:                       |
      |     - identities.value                |     - value: added-<run>@example.com  |
      |     - identities.verified             |       verified: true                  |
      |   deep:                               |     - value: own-<run>@example.com    |
      |     identities:                       |       verified: false                 |
      |       _sort: value                    |     - value: subject-<run>            |
      |                                       |       verified: false                 |
    And these mails were sent:
      | to                      | mail                               |
      | added-<run>@example.com | subject: Verify your email address |

  Scenario: an identity is flagged primary, then removed down to the last
    Given the rows of directus_users:
      | id           | token         |
      | <own-user>   | <own-token>   |
      | <other-user> | <other-token> |
    And the rows of directus_user_identities:
      | id      | user         | kind  | value                   | primary | verified |
      | <own>   | <own-user>   | email | own-<run>@example.com   | true    | true     |
      | <added> | <own-user>   | email | added-<run>@example.com | false   | true     |
      | <other> | <other-user> | email | other-<run>@example.com | true    | true     |
    Then these requests get these responses:
      | request                            | response                                |
      | as: public                         | code: 401                               |+
      | method: PATCH                      | body:                                   |
      | path: /users/me/identities/<added> |   errors:                               |
      | payload:                           |     - message: >-                       |
      |   primary: true                    |         Invalid user credentials.       |
      | as: <own-token>                    | code: 400                               |+
      | method: PATCH                      | body:                                   |
      | path: /users/me/identities/<added> |   errors:                               |
      | payload:                           |     - message: >-                       |
      |   primary: 'true'                  |         Invalid payload. "primary" must |
      |                                    |         be a boolean.                   |
      | as: <own-token>                    | code: 403                               |+
      | method: PATCH                      | body:                                   |
      | path: /users/me/identities/<other> |   errors:                               |
      | payload:                           |     - message: >-                       |
      |   primary: true                    |         The identity "<other>"          |
      |                                    |         isn't one of the account's      |
      | as: <own-token>                    | code: 400                               |+
      | method: DELETE                     | body:                                   |
      | path: /users/me/identities/<own>   |   errors:                               |
      |                                    |     - message: >-                       |
      |                                    |         Invalid payload. The identity   |
      |                                    |         "<own>" is the account's        |
      |                                    |         primary identity: flag another  |
      |                                    |         one primary first.              |
      | as: <own-token>                    | code: 400                               |+
      | method: PATCH                      | body:                                   |
      | path: /users/me/identities/<own>   |   errors:                               |
      | payload:                           |     - message: >-                       |
      |   primary: false                   |         Invalid payload. The identity   |
      |                                    |         "<own>" is the account's        |
      |                                    |         primary identity: flag another  |
      |                                    |         one primary instead.            |
      | as: <own-token>                    | code: 204                               |+
      | method: PATCH                      |                                         |
      | path: /users/me/identities/<added> |                                         |
      | payload: {}                        |                                         |
      | as: <own-token>                    | code: 204                               |+
      | method: PATCH                      |                                         |
      | path: /users/me/identities/<added> |                                         |
      | payload:                           |                                         |
      |   primary: true                    |                                         |
      | method: GET                        | code: 200                               |+
      | path: /users/<own-user>            | body:                                   |
      | query:                             |   data:                                 |
      |   fields:                          |     identities:                         |
      |     - identities.id                |     - id: <added>                       |
      |     - identities.primary           |       primary: true                     |
      |   deep:                            |     - id: <own>                         |
      |     identities:                    |       primary: false                    |
      |       _sort: value                 |                                         |
      | as: public                         | code: 401                               |+
      | method: DELETE                     | body:                                   |
      | path: /users/me/identities/<own>   |   errors:                               |
      |                                    |     - message: >-                       |
      |                                    |         Invalid user credentials.       |
      | as: <own-token>                    | code: 403                               |+
      | method: DELETE                     | body:                                   |
      | path: /users/me/identities/<other> |   errors:                               |
      |                                    |     - message: >-                       |
      |                                    |         The identity "<other>"          |
      |                                    |         isn't one of the account's      |
      | as: <own-token>                    | code: 204                               |+
      | method: DELETE                     |                                         |
      | path: /users/me/identities/<own>   |                                         |
      | as: <own-token>                    | code: 400                               |+
      | method: DELETE                     | body:                                   |
      | path: /users/me/identities/<added> |   errors:                               |
      |                                    |     - message: >-                       |
      |                                    |         Invalid payload. The identity   |
      |                                    |         "<added>" is the                |
      |                                    |         account's last identity.        |
      | as: public                         | code: 401                               |+
      | method: POST                       | body:                                   |
      | path: /users/me/identities         |   errors:                               |
      | payload:                           |     - message: >-                       |
      |   kind: email                      |         Invalid user credentials.       |
      |   value: public-<run>@example.com  |                                         |

  Scenario: an identity flagged primary in a users PATCH unflags the account's other
    Given the rows of directus_users:
      | id         |
      | <own-user> |
    And the rows of directus_user_identities:
      | id      | user       | kind  | value                   | primary | verified |
      | <own>   | <own-user> | email | own-<run>@example.com   | true    | true     |
      | <added> | <own-user> | email | added-<run>@example.com | false   | true     |
    Then these requests get these responses:
      | request                  | response             |
      | method: PATCH            | code: 200            |+
      | path: /users/<own-user>  |                      |
      | payload:                 |                      |
      |   identities:            |                      |
      |     update:              |                      |
      |       - id: <added>      |                      |
      |         primary: true    |                      |
      | method: GET              | code: 200            |+
      | path: /users/<own-user>  | body:                |
      | query:                   |   data:              |
      |   fields:                |     identities:      |
      |     - identities.id      |     - id: <added>    |
      |     - identities.primary |       primary: true  |
      |   deep:                  |     - id: <own>      |
      |     identities:          |       primary: false |
      |       _sort: value       |                      |

  Scenario: an account's identities hold exactly one flagged primary
    Given the rows of directus_policies:
      | id           | name      | app_access | admin_access |
      | <own-policy> | own-<run> | false      | false        |
    And the rows of directus_permissions:
      | policy       | collection     | action | fields   |
      | <own-policy> | directus_users | update | password |
      | <own-policy> | directus_users | read   | id       |
    And the rows of directus_users:
      | id         | token       |
      | <own-user> | <own-token> |
    And the rows of directus_access:
      | id           | user       | policy       |
      | <own-access> | <own-user> | <own-policy> |
    Then these requests get these responses:
      | request                             | response                              |
      | method: POST                        | code: 400                             |+
      | path: /users                        | body:                                 |
      | payload:                            |   errors:                             |
      |   identities:                       |     - message: >-                     |
      |     - kind: email                   |         Invalid payload. An account   |
      |       value: none-<run>@example.com |         with several identities flags |
      |     - kind: mockoauth               |         one of them "primary".        |
      |       value: none-<run>             |                                       |
      | method: POST                        | code: 400                             |+
      | path: /users                        | body:                                 |
      | payload:                            |   errors:                             |
      |   identities:                       |     - message: >-                     |
      |     - kind: email                   |         Invalid payload. An account   |
      |       value: both-<run>@example.com |         flags only one of its         |
      |       primary: true                 |         identities "primary".         |
      |     - kind: mockoauth               |                                       |
      |       value: both-<run>             |                                       |
      |       primary: true                 |                                       |
      | method: POST                        | code: 200                             |+
      | path: /users                        |                                       |
      | payload:                            |                                       |
      |   id: <single-user>                 |                                       |
      |   identities:                       |                                       |
      |     - kind: mockoauth               |                                       |
      |       value: single-<run>           |                                       |
      |       primary: false                |                                       |
      | method: GET                         | code: 200                             |+
      | path: /users/<single-user>          | body:                                 |
      | query:                              |   data:                               |
      |   fields:                           |     identities:                       |
      |     - identities.primary            |       - primary: true                 |
      | as: <own-token>                     | code: 200                             |+
      | method: POST                        |                                       |
      | path: /users/me/identities          |                                       |
      | payload:                            |                                       |
      |   kind: email                       |                                       |
      |   value: first-<run>@example.com    |                                       |
      | method: GET                         | code: 200                             |+
      | path: /users/<own-user>             | body:                                 |
      | query:                              |   data:                               |
      |   fields:                           |     identities:                       |
      |     - identities.value              |       - value: >-                     |
      |     - identities.primary            |           first-<run>@example.com     |
      |                                     |         primary: true                 |

  Scenario: a new identity flagged primary beside the account's primary is refused
    Given the rows of directus_users:
      | id         |
      | <own-user> |
    And the rows of directus_user_identities:
      | id    | user       | kind  | value                 | primary |
      | <own> | <own-user> | email | own-<run>@example.com | true    |
    Then these requests get these responses:
      | request                          | response                            |
      | method: PATCH                    | code: 400                           |+
      | path: /users/<own-user>          | body:                               |
      | payload:                         |   errors:                           |
      |   identities:                    |     - message: >-                   |
      |     create:                      |         Invalid payload. An account |
      |       - kind: mockoauth          |         flags only one of its       |
      |         value: second-<run>      |         identities "primary".       |
      |         primary: true            |                                     |
      | method: PATCH                    | code: 400                           |+
      | path: /users/<own-user>          | body:                               |
      | payload:                         |   errors:                           |
      |   identities:                    |     - message: >-                   |
      |     - id: <own>                  |         Invalid payload. An account |
      |     - kind: mockoauth            |         flags only one of its       |
      |       value: listed-<run>        |         identities "primary".       |
      |       primary: true              |                                     |
      | method: GET                      | code: 200                           |+
      | path: /users/<own-user>          | body:                               |
      | query:                           |   data:                             |
      |   fields:                        |     identities:                     |
      |     - identities.id              |       - id: <own>                   |
      |     - identities.primary         |         primary: true               |

  Scenario: a users PATCH emptying the identities is refused by the identity rule
    Given the rows of directus_users:
      | id         |
      | <own-user> |
    And the rows of directus_user_identities:
      | id    | user       | kind  | value                 | primary |
      | <own> | <own-user> | email | own-<run>@example.com | true    |
    Then these requests get these responses:
      | request                      | response                         |
      | method: PATCH                | code: 400                        |+
      | path: /users/<own-user>      | body:                            |
      | payload:                     |   errors:                        |
      |   identities: []             |     - message: >-                |
      |                              |         Invalid payload. The     |
      |                              |         identity "<own>" is the  |
      |                              |         account's last identity. |
      | method: PATCH                | code: 400                        |+
      | path: /users/<own-user>      | body:                            |
      | payload:                     |   errors:                        |
      |   identities:                |     - message: >-                |
      |     - kind: email            |         Invalid payload. The     |
      |       value: new-<run>@e.com |         identity "<own>" is the  |
      |                              |         account's primary        |
      |                              |         identity: flag another   |
      |                              |         one primary first.       |
      | method: GET                  | code: 200                        |+
      | path: /users/<own-user>      | body:                            |
      | query:                       |   data:                          |
      |   fields:                    |     identities:                  |
      |     - identities.value       |     - value:                     |
      |                              |         own-<run>@example.com    |

  Scenario: a two-factor secret is generated against the account's password
    Given these requests are sent:
      | request                                 | response  |
      | method: POST                            | code: 200 |+
      | path: /users                            |           |
      | payload:                                |           |
      |   id: <password-user>                   |           |
      |   password: user-password               |           |
      |   identities:                           |           |
      |     - kind: email                       |           |
      |       value: password-<run>@example.com |           |
      |   token: <password-token>               |           |
    And the rows of directus_users:
      | id         | token       |
      | <sso-user> | <sso-token> |
    And the rows of directus_user_identities:
      | id    | user       | kind      | value         | primary |
      | <sso> | <sso-user> | mockoauth | subject-<run> | true    |
    Then these requests get these responses:
      | request                      | response                               |
      | as: <password-token>         | code: 400                              |+
      | method: POST                 | body:                                  |
      | path: /users/me/tfa/generate |   errors:                              |
      | payload: {}                  |     - message: >-                      |
      |                              |         Invalid payload. "password" is |
      |                              |         required.                      |
      | as: <password-token>         | code: 401                              |+
      | method: POST                 | body:                                  |
      | path: /users/me/tfa/generate |   errors:                              |
      | payload:                     |     - message: >-                      |
      |   password: wrong-password   |         Invalid user credentials.      |
      | as: <password-token>         | code: 200                              |+
      | method: POST                 |                                        |
      | path: /users/me/tfa/generate |                                        |
      | payload:                     |                                        |
      |   password: user-password    |                                        |
      | as: <sso-token>              | code: 401                              |+
      | method: POST                 | body:                                  |
      | path: /users/me/tfa/generate |   errors:                              |
      | payload:                     |     - message: >-                      |
      |   password: any-password     |         Invalid user credentials.      |


  Scenario: removing an identity ends the sessions logged in through it
    Given these requests are sent:
      | request                             | response  |
      | method: POST                        | code: 200 |+
      | path: /users                        |           |
      | payload:                            |           |
      |   id: <owner-user>                  |           |
      |   password: user-password           |           |
      |   identities:                       |           |
      |     - kind: email                   |           |
      |       value: kept-<run>@example.com |           |
      |       verified: true                |           |
    And the rows of directus_user_identities:
      | id        | user         | kind  | value                  | verified | primary |
      | <removed> | <owner-user> | email | gone-<run>@example.com | true     | false   |
    Then these requests get these responses:
      | request                              | response                          |
      | method: POST                         | code: 200                         |+
      | path: /auth/login/email              |                                   |
      | payload:                             |                                   |
      |   email: kept-<run>@example.com      |                                   |
      |   password: user-password            |                                   |
      |   mode: session                      |                                   |
      | remember_session: kept-session       |                                   |
      | method: POST                         | code: 200                         |+
      | path: /auth/login/email              |                                   |
      | payload:                             |                                   |
      |   email: gone-<run>@example.com      |                                   |
      |   password: user-password            |                                   |
      |   mode: session                      |                                   |
      | remember_session: removed-session    |                                   |
      | as: <kept-session>                   | code: 204                         |+
      | method: DELETE                       |                                   |
      | path: /users/me/identities/<removed> |                                   |
      | as: <removed-session>                | code: 401                         |+
      | method: GET                          | body:                             |
      | path: /users/me                      |   errors:                         |
      |                                      |     - message: >-                 |
      |                                      |         Invalid user credentials. |
      | as: <kept-session>                   | code: 200                         |+
      | method: GET                          | body:                             |
      | path: /users/me                      |   data:                           |
      |                                      |     id: <owner-user>              |

  Scenario: an app user reads their SSO identity with its subject
    Given these requests are sent:
      | request                               | response  |
      | method: POST                          | code: 200 |+
      | path: /policies                       |           |
      | payload:                              |           |
      |   id: <reader-policy>                 |           |
      |   name: reader-<run>                  |           |
      |   app_access: true                    |           |
      |   admin_access: false                 |           |
      | method: POST                          | code: 200 |+
      | path: /users                          |           |
      | payload:                              |           |
      |   id: <reader-user>                   |           |
      |   token: <reader-token>               |           |
      |   identities:                         |           |
      |     - kind: email                     |           |
      |       value: reader-<run>@example.com |           |
      |   policies:                           |           |
      |     - policy: <reader-policy>         |           |
    And the rows of directus_user_identities:
      | id    | user          | kind      | value         | primary |
      | <sso> | <reader-user> | mockoauth | subject-<run> | false   |
    Then these requests get these responses:
      | request                | response                                |
      | as: <reader-token>     | code: 200                               |+
      | method: GET            | body:                                   |
      | path: /users/me        |   data:                                 |
      | query:                 |     identities:                         |
      |   fields:              |       - kind: email                     |
      |     - identities.kind  |         value: reader-<run>@example.com |
      |     - identities.value |       - kind: mockoauth                 |
      |   deep:                |         value: subject-<run>            |
      |     identities:        |                                         |
      |       _sort: kind      |                                         |
