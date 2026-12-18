Feature: Users are updated by query, by themselves and in their sessions

  - `!totp <secret>` stands for the one-time password an authenticator app
    shows for that secret now.
  - `!between [<low>, <high>]` matches a number from low to high, both
    included.
  - A request authenticates as the admin, or with the token its `as` cell
    holds. `<run>` stands for a value unique to the scenario, and any other
    `<name>` for a uuid of its own, or for the session token a
    `remember_session: name` row stored. A password row holds the hash of
    `first-password`. A response cell states the keys it
    checks.

  Scenario: users matched by a query take the update
    Given these requests are sent:
      | request                                   | response  |
      | method: POST                              | code: 200 |+
      | path: /users                              |           |
      | payload:                                  |           |
      |   - password: user-password               |           |
      |     emails:                               |           |
      |       - address: first-<run>@example.com  |           |
      |     first_name: queried-<run>             |           |
      |     status: draft                         |           |
      |   - password: user-password               |           |
      |     emails:                               |           |
      |       - address: second-<run>@example.com |           |
      |     first_name: queried-<run>             |           |
      |     status: draft                         |           |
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
      | 1       | directus_user_emails     | 2      | 0      | 0      | 0      |
      | 1       | directus_user_identities | 2      | 0      | 0      | 0      |
      | 1       | directus_users           | 4      | 0      | 1      | 0      |

  Scenario: users created together with one email twice are refused
    Then these requests get these responses:
      | request                                  | response                             |
      | method: POST                             | code: 400                            |+
      | path: /users                             | body:                                |
      | payload:                                 |   errors:                            |
      |   - password: user-password              |     - message: >-                    |
      |     emails:                              |        Value                         |
      |       - address: Twice-<run>@example.com |        "["twice-<run>@example.com"]" |
      |   - password: user-password              |        for field "address" in        |
      |     emails:                              |        collection                    |
      |       - address: twice-<run>@example.com |        "directus_user_emails"        |
      |                                          |        has to be unique.             |
    And on postgres the requests ran these statements:
      | request | table             | select | insert | update | delete |
      | 1       | directus_settings | 1      | 0      | 0      | 0      |
      | 1       | directus_users    | 1      | 1      | 0      | 0      |

  Scenario: an admin updates their own name and two-factor secret
    Given these requests are sent:
      | request                               | response  |
      | method: POST                          | code: 200 |+
      | path: /policies                       |           |
      | payload:                              |           |
      |   id: <self-policy>                   |           |
      |   name: self-<run>                    |           |
      |   app_access: true                    |           |
      |   admin_access: true                  |           |
      | method: POST                          | code: 200 |+
      | path: /users                          |           |
      | payload:                              |           |
      |   id: <self-user>                     |           |
      |   password: user-password             |           |
      |   emails:                             |           |
      |     - address: self-<run>@example.com |           |
      |   token: <self-token>                 |           |
      |   policies:                           |           |
      |     - policy: <self-policy>           |           |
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
      | 1       | directus_user_emails     | 1      | 0      | 0      | 0      | 0    |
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
      | 2       | directus_user_emails     | 1      | 0      | 0      | 0      | 0    |
      | 2       | directus_user_identities | 1      | 0      | 0      | 0      | 0    |
      | 2       | directus_users           | 3      | 0      | 1      | 0      | 0    |
      | 4       | directus_access          | 1      | 0      | 0      | 0      | 0    |
      | 4       | directus_activity        | 0      | 1      | 0      | 0      | 0    |
      | 4       | directus_revisions       | 0      | 1      | 0      | 0      | 0    |
      | 4       | directus_user_emails     | 1      | 0      | 0      | 0      | 0    |
      | 4       | directus_user_identities | 1      | 0      | 0      | 0      | 0    |
      | 4       | directus_users           | 2      | 0      | 1      | 0      | 0    |

  Scenario: a users write naming a provider, an identifier or an email is refused
    Given these requests are sent:
      | request                                  | response  |
      | method: POST                             | code: 200 |+
      | path: /policies                          |           |
      | payload:                                 |           |
      |   id: <limited-policy>                   |           |
      |   name: limited-<run>                    |           |
      |   app_access: false                      |           |
      |   admin_access: false                    |           |
      | method: POST                             | code: 200 |+
      | path: /permissions                       |           |
      | payload:                                 |           |
      |   policy: <limited-policy>               |           |
      |   collection: directus_users             |           |
      |   action: update                         |           |
      |   fields:                                |           |
      |     - '*'                                |           |
      | method: POST                             | code: 200 |+
      | path: /users                             |           |
      | payload:                                 |           |
      |   id: <limited-user>                     |           |
      |   password: user-password                |           |
      |   emails:                                |           |
      |     - address: limited-<run>@example.com |           |
      |   token: <limited-token>                 |           |
      |   policies:                              |           |
      |     - policy: <limited-policy>           |           |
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
      |                                  |         "identities" instead.       |
      | method: PATCH                    | code: 400                           |+
      | path: /users/<limited-user>      | body:                               |
      | payload:                         |   errors:                           |
      |   external_identifier: ext-<run> |     - message: >-                   |
      |                                  |         Invalid payload. Users have |
      |                                  |         no "external_identifier"    |
      |                                  |         field: write "identities"   |
      |                                  |         instead.                    |
      | method: PATCH                    | code: 400                           |+
      | path: /users/<limited-user>      | body:                               |
      | payload:                         |   errors:                           |
      |   email: other-<run>@example.com |     - message: >-                   |
      |                                  |         Invalid payload. Users have |
      |                                  |         no "email" field: write     |
      |                                  |         "emails" instead.           |
      | method: GET                      | code: 200                           |+
      | path: /users/<limited-user>      | body:                               |
      | query:                           |   data:                             |
      |   fields:                        |     emails:                         |
      |     - emails.address             |       - address: >-                 |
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
      | request                                  | response  |
      | method: POST                             | code: 200 |+
      | path: /policies                          |           |
      | payload:                                 |           |
      |   id: <session-policy>                   |           |
      |   name: session-<run>                    |           |
      |   app_access: true                       |           |
      |   admin_access: true                     |           |
      | method: POST                             | code: 200 |+
      | path: /users                             |           |
      | payload:                                 |           |
      |   id: <session-user>                     |           |
      |   emails:                                |           |
      |     - address: session-<run>@example.com |           |
      |   password: first-password               |           |
      |   policies:                              |           |
      |     - policy: <session-policy>           |           |
      | method: POST                             | code: 200 |+
      | path: /auth/login/email                  |           |
      | payload:                                 |           |
      |   email: session-<run>@example.com       |           |
      |   password: first-password               |           |
      |   mode: session                          |           |
      | remember_session: kept-session           |           |
      | method: POST                             | code: 200 |+
      | path: /auth/login/email                  |           |
      | payload:                                 |           |
      |   email: session-<run>@example.com       |           |
      |   password: first-password               |           |
      |   mode: session                          |           |
      | remember_session: other-session          |           |
    Then these requests get these responses:
      | request                     | response                                   |
      | as: <kept-session>          | code: 403                                  |+
      | method: PATCH               | body:                                      |
      | path: /users/me             |   errors:                                  |
      | payload:                    |     - message: >-                          |
      |   password: second-password |         Confirm it is you again            |
      |                             |         first.                             |
      | as: <kept-session>          | code: 204                                  |+
      | method: POST                |                                            |
      | path: /auth/reauthenticate  |                                            |
      | payload:                    |                                            |
      |   password: first-password  |                                            |
      | as: <kept-session>          | code: 200                                  |+
      | method: PATCH               |                                            |
      | path: /users/me             |                                            |
      | payload:                    |                                            |
      |   password: second-password |                                            |
      | as: <other-session>         | code: 401                                  |+
      | method: GET                 | body:                                      |
      | path: /users/me             |   errors:                                  |
      |                             |     - message: >-                          |
      |                             |         Invalid user credentials.          |
      | as: <kept-session>          | code: 200                                  |+
      | method: GET                 | body:                                      |
      | path: /users/me             |   data:                                    |
      | query:                      |     emails:                                |
      |   fields: emails.address    |       - address: session-<run>@example.com |
      | method: PATCH               | code: 200                                  |+
      | path: /users/<session-user> | body:                                      |
      | payload:                    |   data:                                    |
      |   status: suspended         |     status: suspended                      |
      | method: PATCH               | code: 200                                  |+
      | path: /users/<session-user> | body:                                      |
      | payload:                    |   data:                                    |
      |   status: active            |     status: active                         |
      | as: <kept-session>          | code: 401                                  |+
      | method: GET                 | body:                                      |
      | path: /users/me             |   errors:                                  |
      |                             |     - message: >-                          |
      |                             |         Invalid user credentials.          |
    And on postgres the requests ran these statements:
      | request | table                    | select | insert | update | delete |
      | 3       | directus_access          | 2      | 0      | 0      | 0      |
      | 3       | directus_activity        | 0      | 1      | 0      | 0      |
      | 3       | directus_revisions       | 0      | 1      | 0      | 0      |
      | 3       | directus_sessions        | 2      | 0      | 0      | 1      |
      | 3       | directus_settings        | 1      | 0      | 0      | 0      |
      | 3       | directus_user_emails     | 2      | 0      | 0      | 0      |
      | 3       | directus_user_identities | 2      | 0      | 0      | 0      |
      | 3       | directus_users           | 2      | 0      | 1      | 0      |
      | 6       | directus_access          | 3      | 0      | 0      | 0      |
      | 6       | directus_activity        | 0      | 1      | 0      | 0      |
      | 6       | directus_revisions       | 0      | 1      | 0      | 0      |
      | 6       | directus_roles           | 1      | 0      | 0      | 0      |
      | 6       | directus_sessions        | 0      | 0      | 0      | 1      |
      | 6       | directus_user_emails     | 2      | 0      | 0      | 0      |
      | 6       | directus_user_identities | 2      | 0      | 0      | 0      |
      | 6       | directus_users           | 4      | 0      | 1      | 0      |
      | 7       | directus_access          | 2      | 0      | 0      | 0      |
      | 7       | directus_activity        | 0      | 1      | 0      | 0      |
      | 7       | directus_revisions       | 0      | 1      | 0      | 0      |
      | 7       | directus_user_emails     | 2      | 0      | 0      | 0      |
      | 7       | directus_user_identities | 2      | 0      | 0      | 0      |
      | 7       | directus_users           | 3      | 0      | 1      | 0      |

  Scenario: an address is added by the link mailed to it, never written before
    Given the rows of directus_users:
      | id    | password                                                              |
      | <own> | $argon2id$v=19$m=1024,p=1,t=1$BcPsdrIsNpFpkpLtDh95FA$PyzvmEPs65/hmc0s |
    And the rows of directus_user_emails:
      | id            | user  | address               | primary |
      | <own-address> | <own> | own-<run>@example.com | true    |
    Then these requests get these responses:
      | request                              | response                           |
      | method: POST                         | code: 200                          |+
      | path: /auth/login/email              |                                    |
      | payload:                             |                                    |
      |   email: own-<run>@example.com       |                                    |
      |   password: first-password           |                                    |
      |   mode: session                      |                                    |
      | remember_session: own-session        |                                    |
      | as: <own-session>                    | code: 400                          |+
      | method: PATCH                        | body:                              |
      | path: /users/me/emails/<own-address> |   errors:                          |
      | payload:                             |     - message: >-                  |
      |   address: renamed-<run>@example.com |         Invalid payload. You can't |
      |                                      |         change the "address" value |
      |                                      |         manually.                  |
      | as: public                           | code: 401                          |+
      | method: POST                         | body:                              |
      | path: /users/me/emails               |   errors:                          |
      | payload:                             |     - message: >-                  |
      |   address: added-<run>@example.com   |         Invalid user credentials.  |
      | as: <own-session>                    | code: 403                          |+
      | method: POST                         | body:                              |
      | path: /users/me/emails               |   errors:                          |
      | payload:                             |     - message: >-                  |
      |   address: added-<run>@example.com   |         Confirm it is you again    |
      |                                      |         first.                     |
      | as: <own-session>                    | code: 204                          |+
      | method: POST                         |                                    |
      | path: /auth/reauthenticate           |                                    |
      | payload:                             |                                    |
      |   password: first-password           |                                    |
      | as: <own-session>                    | code: 204                          |+
      | method: POST                         |                                    |
      | path: /users/me/emails               |                                    |
      | payload:                             |                                    |
      |   address: added-<run>@example.com   |                                    |
      | method: GET                          | code: 200                          |+
      | path: /users/<own>                   | body:                              |
      | query:                               |   data:                            |
      |   fields:                            |     emails:                        |
      |     - emails.address                 |       - address: >-                |
      |     - emails.identities.kind         |           own-<run>@example.com    |
      |     - emails.primary                 |         identities: []             |
      |                                      |         primary: true              |
      | method: POST                         | code: 401                          |+
      | path: /auth/login/email              | body:                              |
      | payload:                             |   errors:                          |
      |   email: added-<run>@example.com     |     - message: >-                  |
      |   password: first-password           |         Invalid user credentials.  |
    And these mails were sent:
      | to                      | mail                               |
      | added-<run>@example.com | subject: Verify your email address |

  Scenario: a link verifies its address for the account's password or session
    Given the rows of directus_users:
      | id    | password                                                              |
      | <own> | $argon2id$v=19$m=1024,p=1,t=1$BcPsdrIsNpFpkpLtDh95FA$PyzvmEPs65/hmc0s |
    And the rows of directus_user_emails:
      | id            | user  | address               | primary |
      | <own-address> | <own> | own-<run>@example.com | true    |
    Then these requests get these responses:
      | request                              | response                             |
      | method: POST                         | code: 403                            |+
      | path: /users/emails/verify           | body:                                |
      | payload:                             |   errors:                            |
      |   token: not-a-token                 |     - message: >-                    |
      |                                      |         Invalid token.               |
      | method: POST                         | code: 403                            |+
      | path: /users/emails/verify           | body:                                |
      | payload:                             |   errors:                            |
      |   token: !jwt                        |     - message: >-                    |
      |     user: <own>                      |         Not an email verification    |
      |     address: added-<run>@example.com |         token                        |
      |     flow: add                        |                                      |
      |     scope: password-reset            |                                      |
      |     iat: 4102444800                  |                                      |
      |   password: first-password           |                                      |
      | method: POST                         | code: 403                            |+
      | path: /users/emails/verify           | body:                                |
      | payload:                             |   errors:                            |
      |   token: !jwt                        |     - message: >-                    |
      |     user: <own>                      |         Log in to the account first, |
      |     address: added-<run>@example.com |         with a password.             |
      |     flow: add                        |                                      |
      |     scope: email-verification        |                                      |
      |     iat: 4102444800                  |                                      |
      | method: POST                         | code: 401                            |+
      | path: /users/emails/verify           | body:                                |
      | payload:                             |   errors:                            |
      |   token: !jwt                        |     - message: >-                    |
      |     user: <own>                      |         Invalid user credentials.    |
      |     address: added-<run>@example.com |                                      |
      |     flow: add                        |                                      |
      |     scope: email-verification        |                                      |
      |     iat: 4102444800                  |                                      |
      |   password: wrong-password           |                                      |
      | method: POST                         | code: 204                            |+
      | path: /users/emails/verify           |                                      |
      | payload:                             |                                      |
      |   token: !jwt                        |                                      |
      |     user: <own>                      |                                      |
      |     address: added-<run>@example.com |                                      |
      |     flow: add                        |                                      |
      |     scope: email-verification        |                                      |
      |     iat: 4102444800                  |                                      |
      |   password: first-password           |                                      |
      | method: POST                         | code: 204                            |+
      | path: /users/emails/verify           |                                      |
      | payload:                             |                                      |
      |   token: !jwt                        |                                      |
      |     user: <own>                      |                                      |
      |     address: added-<run>@example.com |                                      |
      |     flow: add                        |                                      |
      |     scope: email-verification        |                                      |
      |     iat: 4102444800                  |                                      |
      |   password: first-password           |                                      |
      | method: POST                         | code: 200                            |+
      | path: /auth/login/email              |                                      |
      | payload:                             |                                      |
      |   email: own-<run>@example.com       |                                      |
      |   password: first-password           |                                      |
      |   mode: session                      |                                      |
      | remember_session: own-session        |                                      |
      | as: <own-session>                    | code: 204                            |+
      | method: POST                         |                                      |
      | path: /users/emails/verify           |                                      |
      | payload:                             |                                      |
      |   token: !jwt                        |                                      |
      |     user: <own>                      |                                      |
      |     address: own-<run>@example.com   |                                      |
      |     flow: sign-up                    |                                      |
      |     scope: email-verification        |                                      |
      |     iat: 4102444800                  |                                      |
      | as: <own-session>                    | code: 204                            |+
      | method: POST                         |                                      |
      | path: /auth/reauthenticate           |                                      |
      | payload:                             |                                      |
      |   password: first-password           |                                      |
      | as: <own-session>                    | code: 400                            |+
      | method: POST                         | body:                                |
      | path: /users/me/emails               |   errors:                            |
      | payload:                             |     - message: >-                    |
      |   address: added-<run>@example.com   |         "added-<run>@example.com"    |
      |                                      |         is already an address of     |
      |                                      |         this account.                |
      | method: GET                          | code: 200                            |+
      | path: /users/<own>                   | body:                                |
      | query:                               |   data:                              |
      |   fields:                            |     emails:                          |
      |     - emails.address                 |       - address: >-                  |
      |     - emails.identities.kind         |           added-<run>@example.com    |
      |     - emails.primary                 |         identities:                  |
      |   deep:                              |           - kind: mail-link          |
      |     emails:                          |         primary: false               |
      |       _sort: address                 |       - address: >-                  |
      |                                      |           own-<run>@example.com      |
      |                                      |         identities:                  |
      |                                      |           - kind: mail-link          |
      |                                      |         primary: true                |

  Scenario: an address is flagged primary, then removed down to the last
    Given the rows of directus_users:
      | id      | password                                                              |
      | <own>   | $argon2id$v=19$m=1024,p=1,t=1$BcPsdrIsNpFpkpLtDh95FA$PyzvmEPs65/hmc0s |
      | <other> | $argon2id$v=19$m=1024,p=1,t=1$BcPsdrIsNpFpkpLtDh95FA$PyzvmEPs65/hmc0s |
    And the rows of directus_user_emails:
      | id            | user    | address                 | primary |
      | <own-address> | <own>   | own-<run>@example.com   | true    |
      | <added>       | <own>   | added-<run>@example.com | false   |
      | <foreign>     | <other> | other-<run>@example.com | true    |
    And the rows of directus_user_identities:
      | id              | user    | kind      | value                   | email         |
      | <own-proof>     | <own>   | mail-link | own-<run>@example.com   | <own-address> |
      | <added-proof>   | <own>   | mail-link | added-<run>@example.com | <added>       |
      | <foreign-proof> | <other> | mail-link | other-<run>@example.com | <foreign>     |
    Then these requests get these responses:
      | request                              | response                             |
      | method: POST                         | code: 200                            |+
      | path: /auth/login/email              |                                      |
      | payload:                             |                                      |
      |   email: own-<run>@example.com       |                                      |
      |   password: first-password           |                                      |
      |   mode: session                      |                                      |
      | remember_session: own-session        |                                      |
      | as: public                           | code: 401                            |+
      | method: PATCH                        | body:                                |
      | path: /users/me/emails/<added>       |   errors:                            |
      | payload:                             |     - message: >-                    |
      |   primary: true                      |         Invalid user credentials.    |
      | as: <own-session>                    | code: 400                            |+
      | method: PATCH                        | body:                                |
      | path: /users/me/emails/<added>       |   errors:                            |
      | payload:                             |     - message: >-                    |
      |   primary: 'true'                    |         Invalid payload. "primary"   |
      |                                      |         must be a boolean.           |
      | as: <own-session>                    | code: 403                            |+
      | method: PATCH                        | body:                                |
      | path: /users/me/emails/<foreign>     |   errors:                            |
      | payload:                             |     - message: >-                    |
      |   primary: true                      |         The address "<foreign>"      |
      |                                      |         isn't one of the account's   |
      | as: <own-session>                    | code: 400                            |+
      | method: PATCH                        | body:                                |
      | path: /users/me/emails/<own-address> |   errors:                            |
      | payload:                             |     - message: >-                    |
      |   primary: false                     |         Invalid payload. The address |
      |                                      |         "<own-address>" is the       |
      |                                      |         account's primary address:   |
      |                                      |         flag another one primary     |
      |                                      |         instead.                     |
      | as: <own-session>                    | code: 204                            |+
      | method: PATCH                        |                                      |
      | path: /users/me/emails/<added>       |                                      |
      | payload: {}                          |                                      |
      | as: <own-session>                    | code: 204                            |+
      | method: PATCH                        |                                      |
      | path: /users/me/emails/<added>       |                                      |
      | payload:                             |                                      |
      |   primary: true                      |                                      |
      | method: GET                          | code: 200                            |+
      | path: /users/<own>                   | body:                                |
      | query:                               |   data:                              |
      |   fields:                            |     emails:                          |
      |     - emails.id                      |       - id: <added>                  |
      |     - emails.primary                 |         primary: true                |
      |   deep:                              |       - id: <own-address>            |
      |     emails:                          |         primary: false               |
      |       _sort: address                 |                                      |
      | as: public                           | code: 401                            |+
      | method: DELETE                       | body:                                |
      | path: /users/me/emails/<own-address> |   errors:                            |
      |                                      |     - message: >-                    |
      |                                      |         Invalid user credentials.    |
      | as: <own-session>                    | code: 403                            |+
      | method: DELETE                       | body:                                |
      | path: /users/me/emails/<own-address> |   errors:                            |
      |                                      |     - message: >-                    |
      |                                      |         Confirm it is you again      |
      |                                      |         first.                       |
      | as: <own-session>                    | code: 204                            |+
      | method: POST                         |                                      |
      | path: /auth/reauthenticate           |                                      |
      | payload:                             |                                      |
      |   password: first-password           |                                      |
      | as: <own-session>                    | code: 403                            |+
      | method: DELETE                       | body:                                |
      | path: /users/me/emails/<foreign>     |   errors:                            |
      |                                      |     - message: >-                    |
      |                                      |         The address "<foreign>"      |
      |                                      |         isn't one of the account's   |
      | as: <own-session>                    | code: 400                            |+
      | method: DELETE                       | body:                                |
      | path: /users/me/emails/<added>       |   errors:                            |
      |                                      |     - message: >-                    |
      |                                      |         Invalid payload. The address |
      |                                      |         "<added>" is the account's   |
      |                                      |         primary address: flag        |
      |                                      |         another one primary first.   |
      | as: <own-session>                    | code: 204                            |+
      | method: DELETE                       |                                      |
      | path: /users/me/emails/<own-address> |                                      |
      | as: <own-session>                    | code: 400                            |+
      | method: DELETE                       | body:                                |
      | path: /users/me/emails/<added>       |   errors:                            |
      |                                      |     - message: >-                    |
      |                                      |         Invalid payload. The address |
      |                                      |         "<added>" is the account's   |
      |                                      |         last address.                |
      | method: GET                          | code: 200                            |+
      | path: /auth-events                   | body:                                |
      | query:                               |   data:                              |
      |   fields: event,address,to_user      |     - event: address_remove          |
      |   filter[from_user][_eq]: <own>      |       address: own-<run>@example.com |
      |                                      |       to_user: null                  |
      | as: <own-session>                    | code: 400                            |+
      | method: POST                         | body:                                |
      | path: /users/emails/verify           |   errors:                            |
      | payload:                             |     - message: >-                    |
      |   token: !jwt                        |         Invalid payload.             |
      |     user: <own>                      |         "own-<run>@example.com" was  |
      |     address: own-<run>@example.com   |         removed from your account    |
      |     flow: add                        |         after this mail was sent.    |
      |     scope: email-verification        |         Add it again to get a new    |
      |     iat: 1000000000                  |         link.                        |

  Scenario: an address flagged primary in a users PATCH unflags the account's other
    Given the rows of directus_users:
      | id    |
      | <own> |
    And the rows of directus_user_emails:
      | id            | user  | address                 | primary |
      | <own-address> | <own> | own-<run>@example.com   | true    |
      | <added>       | <own> | added-<run>@example.com | false   |
    And the rows of directus_user_identities:
      | id            | user  | kind      | value                   | email         |
      | <own-proof>   | <own> | mail-link | own-<run>@example.com   | <own-address> |
      | <added-proof> | <own> | mail-link | added-<run>@example.com | <added>       |
    Then these requests get these responses:
      | request               | response                  |
      | method: PATCH         | code: 200                 |+
      | path: /users/<own>    |                           |
      | payload:              |                           |
      |   emails:             |                           |
      |     update:           |                           |
      |       - id: <added>   |                           |
      |         primary: true |                           |
      | method: GET           | code: 200                 |+
      | path: /users/<own>    | body:                     |
      | query:                |   data:                   |
      |   fields:             |     emails:               |
      |     - emails.id       |       - id: <added>       |
      |     - emails.primary  |         primary: true     |
      |   deep:               |       - id: <own-address> |
      |     emails:           |         primary: false    |
      |       _sort: address  |                           |

  Scenario: an account's addresses hold exactly one flagged primary
    Given the rows of directus_users:
      | id      |
      | <empty> |
    Then these requests get these responses:
      | request                                  | response                             |
      | method: POST                             | code: 400                            |+
      | path: /users                             | body:                                |
      | payload:                                 |   errors:                            |
      |   emails:                                |     - message: >-                    |
      |     - address: none-<run>@example.com    |         Invalid payload. An account  |
      |     - address: none2-<run>@example.com   |         with several addresses flags |
      |                                          |         one of them "primary".       |
      | method: POST                             | code: 400                            |+
      | path: /users                             | body:                                |
      | payload:                                 |   errors:                            |
      |   emails:                                |     - message: >-                    |
      |     - address: both-<run>@example.com    |         Invalid payload. An account  |
      |       primary: true                      |         flags only one of its        |
      |     - address: both2-<run>@example.com   |         addresses "primary".         |
      |       primary: true                      |                                      |
      | method: POST                             | code: 200                            |+
      | path: /users                             |                                      |
      | payload:                                 |                                      |
      |   id: <single>                           |                                      |
      |   emails:                                |                                      |
      |     - address: single-<run>@example.com  |                                      |
      |       primary: false                     |                                      |
      | method: GET                              | code: 200                            |+
      | path: /users/<single>                    | body:                                |
      | query:                                   |   data:                              |
      |   fields: emails.primary                 |     emails:                          |
      |                                          |       - primary: true                |
      | method: PATCH                            | code: 200                            |+
      | path: /users/<empty>                     |                                      |
      | payload:                                 |                                      |
      |   emails:                                |                                      |
      |     create:                              |                                      |
      |       - address: first-<run>@example.com |                                      |
      | method: GET                              | code: 200                            |+
      | path: /users/<empty>                     | body:                                |
      | query:                                   |   data:                              |
      |   fields: emails.primary                 |     emails:                          |
      |                                          |       - primary: true                |

  Scenario: a new address flagged primary beside the account's primary is refused
    Given the rows of directus_users:
      | id    |
      | <own> |
    And the rows of directus_user_emails:
      | id            | user  | address               | primary |
      | <own-address> | <own> | own-<run>@example.com | true    |
    Then these requests get these responses:
      | request                                   | response                            |
      | method: PATCH                             | code: 400                           |+
      | path: /users/<own>                        | body:                               |
      | payload:                                  |   errors:                           |
      |   emails:                                 |     - message: >-                   |
      |     create:                               |         Invalid payload. An account |
      |       - address: second-<run>@example.com |         flags only one of its       |
      |         primary: true                     |         addresses "primary".        |
      | method: PATCH                             | code: 400                           |+
      | path: /users/<own>                        | body:                               |
      | payload:                                  |   errors:                           |
      |   emails:                                 |     - message: >-                   |
      |     - id: <own-address>                   |         Invalid payload. An account |
      |     - address: listed-<run>@example.com   |         flags only one of its       |
      |       primary: true                       |         addresses "primary".        |
      | method: GET                               | code: 200                           |+
      | path: /users/<own>                        | body:                               |
      | query:                                    |   data:                             |
      |   fields:                                 |     emails:                         |
      |     - emails.id                           |       - id: <own-address>           |
      |     - emails.primary                      |         primary: true               |

  Scenario: a users PATCH emptying the addresses is refused by the address rule
    Given the rows of directus_users:
      | id    |
      | <own> |
    And the rows of directus_user_emails:
      | id            | user  | address               | primary |
      | <own-address> | <own> | own-<run>@example.com | true    |
    Then these requests get these responses:
      | request                              | response                               |
      | method: PATCH                        | code: 400                              |+
      | path: /users/<own>                   | body:                                  |
      | payload:                             |   errors:                              |
      |   emails: []                         |     - message: >-                      |
      |                                      |         Invalid payload. The address   |
      |                                      |         "<own-address>" is the         |
      |                                      |         account's last address.        |
      | method: PATCH                        | code: 400                              |+
      | path: /users/<own>                   | body:                                  |
      | payload:                             |   errors:                              |
      |   emails:                            |     - message: >-                      |
      |     - address: new-<run>@example.com |         Invalid payload. The address   |
      |                                      |         "<own-address>" is the         |
      |                                      |         account's primary address:     |
      |                                      |         flag another one primary       |
      |                                      |         first.                         |
      | method: GET                          | code: 200                              |+
      | path: /users/<own>                   | body:                                  |
      | query:                               |   data:                                |
      |   fields: emails.address             |     emails:                            |
      |                                      |       - address: own-<run>@example.com |

  Scenario: a two-factor secret is generated against the account's password
    Given these requests are sent:
      | request                                   | response  |
      | method: POST                              | code: 200 |+
      | path: /users                              |           |
      | payload:                                  |           |
      |   id: <password-user>                     |           |
      |   password: user-password                 |           |
      |   emails:                                 |           |
      |     - address: password-<run>@example.com |           |
      |   token: <password-token>                 |           |
    And the rows of directus_users:
      | id         | token       |
      | <sso-user> | <sso-token> |
    And the rows of directus_user_identities:
      | id    | user       | kind      | value         |
      | <sso> | <sso-user> | mockoauth | subject-<run> |
    Then these requests get these responses:
      | request                      | response                          |
      | as: <password-token>         | code: 403                         |+
      | method: POST                 | body:                             |
      | path: /users/me/tfa/generate |   errors:                         |
      | payload: {}                  |     - message: >-                 |
      |                              |         Confirm it is you again   |
      |                              |         first.                    |
      | as: <password-token>         | code: 401                         |+
      | method: POST                 | body:                             |
      | path: /users/me/tfa/generate |   errors:                         |
      | payload:                     |     - message: >-                 |
      |   password: wrong-password   |         Invalid user credentials. |
      | as: <password-token>         | code: 200                         |+
      | method: POST                 |                                   |
      | path: /users/me/tfa/generate |                                   |
      | payload:                     |                                   |
      |   password: user-password    |                                   |
      | as: <sso-token>              | code: 401                         |+
      | method: POST                 | body:                             |
      | path: /users/me/tfa/generate |   errors:                         |
      | payload:                     |     - message: >-                 |
      |   password: any-password     |         Invalid user credentials. |

  Scenario: removing an identity ends the sessions logged in through it
    Given the rows of directus_users:
      | id    | password                                                              |
      | <own> | $argon2id$v=19$m=1024,p=1,t=1$BcPsdrIsNpFpkpLtDh95FA$PyzvmEPs65/hmc0s |
    And the rows of directus_user_emails:
      | id            | user  | address               | primary |
      | <own-address> | <own> | own-<run>@example.com | true    |
    And the rows of directus_user_identities:
      | id    | user  | kind | value         |
      | <sso> | <own> | saml | subject-<run> |
    And the rows of directus_sessions:
      | token        | user  | identity | expires              |
      | before-<run> | <own> | <sso>    | 2100-01-01T00:00:00Z |
      | after-<run>  | <own> | <sso>    | 2100-01-01T00:00:00Z |
    Then these requests get these responses:
      | request                          | response                          |
      | method: POST                     | code: 200                         |+
      | path: /auth/refresh              |                                   |
      | payload:                         |                                   |
      |   refresh_token: before-<run>    |                                   |
      |   mode: json                     |                                   |
      | method: POST                     | code: 200                         |+
      | path: /auth/login/email          |                                   |
      | payload:                         |                                   |
      |   email: own-<run>@example.com   |                                   |
      |   password: first-password       |                                   |
      |   mode: session                  |                                   |
      | remember_session: own-session    |                                   |
      | as: <own-session>                | code: 403                         |+
      | method: DELETE                   | body:                             |
      | path: /users/me/identities/<sso> |   errors:                         |
      |                                  |     - message: >-                 |
      |                                  |         Confirm it is you again   |
      |                                  |         first.                    |
      | as: <own-session>                | code: 204                         |+
      | method: POST                     |                                   |
      | path: /auth/reauthenticate       |                                   |
      | payload:                         |                                   |
      |   password: first-password       |                                   |
      | as: <own-session>                | code: 204                         |+
      | method: DELETE                   |                                   |
      | path: /users/me/identities/<sso> |                                   |
      | method: POST                     | code: 401                         |+
      | path: /auth/refresh              | body:                             |
      | payload:                         |   errors:                         |
      |   refresh_token: after-<run>     |     - message: >-                 |
      |   mode: json                     |         Invalid user credentials. |
      | as: <own-session>                | code: 200                         |+
      | method: GET                      | body:                             |
      | path: /users/me                  |   data:                           |
      | query:                           |     id: <own>                     |
      |   fields: id                     |                                   |

  Scenario: an app user reads their SSO identity with its subject
    Given these requests are sent:
      | request                                 | response  |
      | method: POST                            | code: 200 |+
      | path: /policies                         |           |
      | payload:                                |           |
      |   id: <reader-policy>                   |           |
      |   name: reader-<run>                    |           |
      |   app_access: true                      |           |
      |   admin_access: false                   |           |
      | method: POST                            | code: 200 |+
      | path: /users                            |           |
      | payload:                                |           |
      |   id: <reader-user>                     |           |
      |   token: <reader-token>                 |           |
      |   emails:                               |           |
      |     - address: reader-<run>@example.com |           |
      |   policies:                             |           |
      |     - policy: <reader-policy>           |           |
    And the rows of directus_user_identities:
      | id    | user          | kind      | value         |
      | <sso> | <reader-user> | mockoauth | subject-<run> |
    Then these requests get these responses:
      | request                | response                                  |
      | as: <reader-token>     | code: 200                                 |+
      | method: GET            | body:                                     |
      | path: /users/me        |   data:                                   |
      | query:                 |     emails:                               |
      |   fields:              |       - address: reader-<run>@example.com |
      |     - identities.kind  |     identities:                           |
      |     - identities.value |       - kind: mockoauth                   |
      |     - emails.address   |         value: subject-<run>              |

  Scenario: a non-admin's write never creates an address or an identity (79 B)
    Given these requests are sent:
      | request                                    | response  |
      | method: POST                               | code: 200 |+
      | path: /policies                            |           |
      | payload:                                   |           |
      |   id: <member-policy>                      |           |
      |   name: member-<run>                       |           |
      |   app_access: true                         |           |
      |   admin_access: false                      |           |
      |   permissions:                             |           |
      |     - collection: directus_users           |           |
      |       action: update                       |           |
      |       fields:                              |           |
      |         - '*'                              |           |
      |       permissions:                         |           |
      |         id:                                |           |
      |           _eq: $CURRENT_USER               |           |
      |     - collection: directus_user_emails     |           |
      |       action: create                       |           |
      |       fields:                              |           |
      |         - '*'                              |           |
      |     - collection: directus_user_identities |           |
      |       action: create                       |           |
      |       fields:                              |           |
      |         - '*'                              |           |
      | method: POST                               | code: 200 |+
      | path: /users                               |           |
      | payload:                                   |           |
      |   id: <member>                             |           |
      |   token: <member-token>                    |           |
      |   emails:                                  |           |
      |     - address: member-<run>@example.com    |           |
      |   policies:                                |           |
      |     - policy: <member-policy>              |           |
    Then these requests get these responses:
      | request                                  | response                           |
      | as: <member-token>                       | code: 400                          |+
      | method: PATCH                            | body:                              |
      | path: /users/me                          |   errors:                          |
      | payload:                                 |     - message: >-                  |
      |   emails:                                |         Invalid payload. Only the  |
      |     create:                              |         register, login and invite |
      |       - address: added-<run>@example.com |         flows write an address.    |
      | as: <member-token>                       | code: 400                          |+
      | method: PATCH                            | body:                              |
      | path: /users/me                          |   errors:                          |
      | payload:                                 |     - message: >-                  |
      |   identities:                            |         Invalid payload. Only the  |
      |     create:                              |         register, login and invite |
      |       - kind: github                     |         flows write an identity.   |
      |         value: octocat-<run>             |                                    |
      | as: <member-token>                       | code: 200                          |+
      | method: POST                             | body:                              |
      | path: /graphql/system                    |   errors:                          |
      | payload:                                 |     - message: >-                  |
      |   query: >-                              |         Invalid payload. Only the  |
      |     mutation {                           |         register, login and invite |
      |     create_user_emails_item(data: {      |         flows write an address.    |
      |     user: "<member>",                    |                                    |
      |     address: "gql-<run>@example.com",    |                                    |
      |     primary: false, verified: false })   |                                    |
      |     { address } }                        |                                    |
      | as: <member-token>                       | code: 200                          |+
      | method: POST                             | body:                              |
      | path: /graphql/system                    |   errors:                          |
      | payload:                                 |     - message: >-                  |
      |   query: >-                              |         Invalid payload. Only the  |
      |     mutation {                           |         register, login and invite |
      |     create_user_identities_item(data: {  |         flows write an identity.   |
      |     user: "<member>",                    |                                    |
      |     kind: "github", value: "gql-<run>"   |                                    |
      |     }) { value } }                       |                                    |
      | method: GET                              | code: 200                          |+
      | path: /users/<member>                    | body:                              |
      | query:                                   |   data:                            |
      |   fields:                                |     emails:                        |
      |     - emails.address                     |       - address: >-                |
      |     - identities.id                      |           member-<run>@example.com |
      |                                          |     identities: []                 |

  Scenario: an admin's own address or identity written by GraphQL needs the proof (189 A)
    Given these requests are sent:
      | request                              | response  |
      | method: POST                         | code: 200 |+
      | path: /policies                      |           |
      | payload:                             |           |
      |   id: <own-policy>                   |           |
      |   name: own-<run>                    |           |
      |   app_access: true                   |           |
      |   admin_access: true                 |           |
      | method: POST                         | code: 200 |+
      | path: /users                         |           |
      | payload:                             |           |
      |   id: <own>                          |           |
      |   emails:                            |           |
      |     - address: own-<run>@example.com |           |
      |   password: first-password           |           |
      |   policies:                          |           |
      |     - policy: <own-policy>           |           |
      | method: POST                         | code: 200 |+
      | path: /auth/login/email              |           |
      | payload:                             |           |
      |   email: own-<run>@example.com       |           |
      |   password: first-password           |           |
      |   mode: session                      |           |
      | remember_session: own-session        |           |
    And the rows of directus_user_emails:
      | id      | user  | address                 | primary |
      | <spare> | <own> | spare-<run>@example.com | false   |
    And the rows of directus_user_identities:
      | id            | user  | kind      | value                   | email   |
      | <sso>         | <own> | github    | octocat-<run>           |         |
      | <spare-proof> | <own> | mail-link | spare-<run>@example.com | <spare> |
    Then these requests get these responses:
      | request                                  | response                         |
      | as: <own-session>                        | code: 403                        |+
      | method: POST                             | body:                            |
      | path: /items/directus_user_emails        |   errors:                        |
      | payload:                                 |     - message: >-                |
      |   user: <own>                            |         Forbidden access to      |
      |   address: rest-<run>@example.com        |         directus_* collections   |
      | as: <own-session>                        | code: 200                        |+
      | method: POST                             | body:                            |
      | path: /graphql/system                    |   errors:                        |
      | payload:                                 |     - message: >-                |
      |   query: >-                              |         Confirm it is you again  |
      |     mutation {                           |         first.                   |
      |     create_user_emails_item(data: {      |                                  |
      |     user: { id: "<own>" },               |                                  |
      |     address: "added-<run>@example.com",  |                                  |
      |     verified: true, primary: false })    |                                  |
      |     { address } }                        |                                  |
      | as: <own-session>                        | code: 200                        |+
      | method: POST                             | body:                            |
      | path: /graphql/system                    |   errors:                        |
      | payload:                                 |     - message: >-                |
      |   query: >-                              |         Confirm it is you again  |
      |     mutation {                           |         first.                   |
      |     delete_user_emails_item(             |                                  |
      |     id: "<spare>") { id } }              |                                  |
      | as: <own-session>                        | code: 200                        |+
      | method: POST                             | body:                            |
      | path: /graphql/system                    |   errors:                        |
      | payload:                                 |     - message: >-                |
      |   query: >-                              |         Confirm it is you again  |
      |     mutation {                           |         first.                   |
      |     create_user_identities_item(data: {  |                                  |
      |     user: { id: "<own>" },               |                                  |
      |     kind: "github", value: "added-<run>" |                                  |
      |     }) { value } }                       |                                  |
      | as: <own-session>                        | code: 200                        |+
      | method: POST                             | body:                            |
      | path: /graphql/system                    |   errors:                        |
      | payload:                                 |     - message: >-                |
      |   query: >-                              |         Confirm it is you again  |
      |     mutation {                           |         first.                   |
      |     delete_user_identities_item(         |                                  |
      |     id: "<sso>") { id } }                |                                  |
      | as: <own-session>                        | code: 204                        |+
      | method: POST                             |                                  |
      | path: /auth/reauthenticate               |                                  |
      | payload:                                 |                                  |
      |   password: first-password               |                                  |
      | as: <own-session>                        | code: 200                        |+
      | method: POST                             | body:                            |
      | path: /graphql/system                    |   data:                          |
      | payload:                                 |     create_user_emails_item:     |
      |   query: >-                              |       address: >-                |
      |     mutation {                           |         added-<run>@example.com  |
      |     create_user_emails_item(data: {      |                                  |
      |     user: { id: "<own>" },               |                                  |
      |     address: "added-<run>@example.com",  |                                  |
      |     verified: true, primary: false })    |                                  |
      |     { address } }                        |                                  |
      | as: <own-session>                        | code: 200                        |+
      | method: POST                             | body:                            |
      | path: /graphql/system                    |   data:                          |
      | payload:                                 |     delete_user_emails_item:     |
      |   query: >-                              |       id: <spare>                |
      |     mutation {                           |                                  |
      |     delete_user_emails_item(             |                                  |
      |     id: "<spare>") { id } }              |                                  |
      | as: <own-session>                        | code: 200                        |+
      | method: POST                             | body:                            |
      | path: /graphql/system                    |   data:                          |
      | payload:                                 |     create_user_identities_item: |
      |   query: >-                              |       value: added-<run>         |
      |     mutation {                           |                                  |
      |     create_user_identities_item(data: {  |                                  |
      |     user: { id: "<own>" },               |                                  |
      |     kind: "github", value: "added-<run>" |                                  |
      |     }) { value } }                       |                                  |
      | as: <own-session>                        | code: 200                        |+
      | method: POST                             | body:                            |
      | path: /graphql/system                    |   data:                          |
      | payload:                                 |     delete_user_identities_item: |
      |   query: >-                              |       id: <sso>                  |
      |     mutation {                           |                                  |
      |     delete_user_identities_item(         |                                  |
      |     id: "<sso>") { id } }                |                                  |

  Scenario: a revision of an address or an identity is never reverted (80 C)
    Given these requests are sent:
      | request                                             | response  |
      | method: POST                                        | code: 200 |+
      | path: /users                                        |           |
      | payload:                                            |           |
      |   id: <user>                                        |           |
      |   emails:                                           |           |
      |     - address: reverted-<run>@example.com           |           |
      |   identities:                                       |           |
      |     - kind: github                                  |           |
      |       value: reverted-<run>                         |           |
      | method: GET                                         | code: 200 |+
      | path: /revisions                                    |           |
      | query:                                              |           |
      |   fields: id                                        |           |
      |   filter[collection][_eq]: directus_user_emails     |           |
      |   filter[parent][item][_eq]: <user>                 |           |
      | remember: address-revision                          |           |
      | method: GET                                         | code: 200 |+
      | path: /revisions                                    |           |
      | query:                                              |           |
      |   fields: id                                        |           |
      |   filter[collection][_eq]: directus_user_identities |           |
      |   filter[parent][item][_eq]: <user>                 |           |
      | remember: identity-revision                         |           |
    Then these requests get these responses:
      | request                                 | response                             |
      | method: POST                            | code: 400                            |+
      | path: /utils/revert/<address-revision>  | body:                                |
      |                                         |   errors:                            |
      |                                         |     - message: >-                    |
      |                                         |         Invalid payload. An address  |
      |                                         |         revision can't be reverted.  |
      | method: POST                            | code: 400                            |+
      | path: /utils/revert/<identity-revision> | body:                                |
      |                                         |   errors:                            |
      |                                         |     - message: >-                    |
      |                                         |         Invalid payload. An identity |
      |                                         |         revision can't be reverted.  |

  Scenario: an unverified address holds no proof, a verified one gets stamped (92 C)
    Given the rows of directus_users:
      | id     |
      | <user> |
    And the rows of directus_user_emails:
      | id      | user   | address                 | primary |
      | <first> | <user> | first-<run>@example.com | true    |
    And the rows of directus_user_identities:
      | id            | user   | kind      | value                   | email   |
      | <first-proof> | <user> | mail-link | first-<run>@example.com | <first> |
    Then these requests get these responses:
      | request                                  | response                          |
      | method: PATCH                            | code: 400                         |+
      | path: /users/<user>                      | body:                             |
      | payload:                                 |   errors:                         |
      |   emails:                                |     - message: >-                 |
      |     create:                              |         Invalid payload. An       |
      |       - address: dated-<run>@example.com |         unverified address holds  |
      |         date_verified: >-                |         no "date_verified".       |
      |           2026-01-01T00:00:00.000Z       |                                   |
      | method: PATCH                            | code: 400                         |+
      | path: /users/<user>                      | body:                             |
      | payload:                                 |   errors:                         |
      |   emails:                                |     - message: >-                 |
      |     create:                              |         Invalid payload. An       |
      |       - address: sign-<run>@example.com  |         unverified address holds  |
      |         verified: false                  |         no "user_verified".       |
      |         user_verified: <user>            |                                   |
      | method: PATCH                            | code: 200                         |+
      | path: /users/<user>                      |                                   |
      | payload:                                 |                                   |
      |   emails:                                |                                   |
      |     create:                              |                                   |
      |       - address: stamp-<run>@example.com |                                   |
      |         verified: true                   |                                   |
      | method: GET                              | code: 200                         |+
      | path: /users/<user>                      | body:                             |
      | query:                                   |   data:                           |
      |   fields: emails.address                 |     emails:                       |
      |   deep:                                  |       - address: >-               |
      |     emails:                              |           stamp-<run>@example.com |
      |       _filter:                           |                                   |
      |         identities:                      |                                   |
      |           _some:                         |                                   |
      |             kind:                        |                                   |
      |               _eq: mail-link             |                                   |
      |             date_created:                |                                   |
      |               _nnull: true               |                                   |
      |             user_verified:               |                                   |
      |               _eq: $CURRENT_USER         |                                   |

  Scenario: an unverified address is flagged primary only as the oldest of none verified
    Given the rows of directus_users:
      | id         |
      | <holder>   |
      | <newcomer> |
    And the rows of directus_user_emails:
      | id     | user       | address                | primary | date_created |
      | <kept> | <holder>   | kept-<run>@example.com | true    | 2026-01-01   |
      | <pend> | <holder>   | pend-<run>@example.com | false   | 2026-01-02   |
      | <old>  | <newcomer> | old-<run>@example.com  | false   | 2026-01-01   |
      | <new>  | <newcomer> | new-<run>@example.com  | true    | 2026-01-02   |
    And the rows of directus_user_identities:
      | id           | user     | kind      | value                  | email  |
      | <kept-proof> | <holder> | mail-link | kept-<run>@example.com | <kept> |
    Then these requests get these responses:
      | request                 | response                             |
      | method: PATCH           | code: 400                            |+
      | path: /users/<holder>   | body:                                |
      | payload:                |   errors:                            |
      |   emails:               |     - message: >-                    |
      |     update:             |         Invalid payload. The address |
      |       - id: <pend>      |         "<pend>" is not verified.    |
      |         primary: true   |                                      |
      | method: PATCH           | code: 200                            |+
      | path: /users/<newcomer> |                                      |
      | payload:                |                                      |
      |   emails:               |                                      |
      |     update:             |                                      |
      |       - id: <old>       |                                      |
      |         primary: true   |                                      |
      | method: PATCH           | code: 400                            |+
      | path: /users/<newcomer> | body:                                |
      | payload:                |   errors:                            |
      |   emails:               |     - message: >-                    |
      |     update:             |         Invalid payload. The address |
      |       - id: <new>       |         "<new>" is not verified.     |
      |         primary: true   |                                      |
      | method: GET             | code: 200                            |+
      | path: /users/<newcomer> | body:                                |
      | query:                  |   data:                              |
      |   fields:               |     emails:                          |
      |     - emails.address    |       - address: >-                  |
      |     - emails.primary    |           new-<run>@example.com      |
      |   deep:                 |         primary: false               |
      |     emails:             |       - address: >-                  |
      |       _sort: address    |           old-<run>@example.com      |
      |                         |         primary: true                |

  Scenario: a static token adds no address of its own, nor mails a link off the allow list
    Given these requests are sent:
      | request                              | response  |
      | method: POST                         | code: 200 |+
      | path: /policies                      |           |
      | payload:                             |           |
      |   id: <own-policy>                   |           |
      |   name: own-<run>                    |           |
      |   app_access: true                   |           |
      |   admin_access: false                |           |
      | method: POST                         | code: 200 |+
      | path: /users                         |           |
      | payload:                             |           |
      |   id: <own>                          |           |
      |   token: <own-token>                 |           |
      |   emails:                            |           |
      |     - address: own-<run>@example.com |           |
      |   password: first-password           |           |
      |   policies:                          |           |
      |     - policy: <own-policy>           |           |
    Then these requests get these responses:
      | request                            | response                                |
      | as: <own-token>                    | code: 400                               |+
      | method: POST                       | body:                                   |
      | path: /users/me/emails             |   errors:                               |
      | payload:                           |     - message: >-                       |
      |   address: added-<run>@example.com |         Invalid payload. URL            |
      |   verification_url: >-             |         "https://elsewhere.test/verify" |
      |     https://elsewhere.test/verify  |         can't be used to verify         |
      |                                    |         addresses.                      |
      | as: <own-token>                    | code: 403                               |+
      | method: POST                       | body:                                   |
      | path: /users/me/emails             |   errors:                               |
      | payload:                           |     - message: >-                       |
      |   address: added-<run>@example.com |         Confirm it is you again         |
      |                                    |         first.                          |
      | as: <own-token>                    | code: 403                               |+
      | method: POST                       | body:                                   |
      | path: /auth/reauthenticate         |   errors:                               |
      | payload:                           |     - message: >-                       |
      |   password: first-password         |         Confirm it is you again         |
      |                                    |         first.                          |
      | as: <own-token>                    | code: 403                               |+
      | method: POST                       | body:                                   |
      | path: /users/me/emails             |   errors:                               |
      | payload:                           |     - message: >-                       |
      |   address: added-<run>@example.com |         Confirm it is you again         |
      |                                    |         first.                          |

  Scenario: a refreshed session keeps the proof of the session it replaces (156 A)
    Given the rows of directus_users:
      | id    | password                                                              |
      | <own> | $argon2id$v=19$m=1024,p=1,t=1$BcPsdrIsNpFpkpLtDh95FA$PyzvmEPs65/hmc0s |
    And the rows of directus_user_emails:
      | id            | user  | address               | primary |
      | <own-address> | <own> | own-<run>@example.com | true    |
    And the rows of directus_user_identities:
      | id          | user  | kind      | value                 | email         |
      | <own-proof> | <own> | mail-link | own-<run>@example.com | <own-address> |
    Then these requests get these responses:
      | request                                        | response  |
      | method: POST                                   | code: 200 |+
      | path: /auth/login/email                        |           |
      | payload:                                       |           |
      |   email: own-<run>@example.com                 |           |
      |   password: first-password                     |           |
      |   mode: session                                |           |
      | remember_session: own-session                  |           |
      | as: <own-session>                              | code: 204 |+
      | method: POST                                   |           |
      | path: /auth/reauthenticate                     |           |
      | payload:                                       |           |
      |   password: first-password                     |           |
      | as: <own-session>                              | code: 200 |+
      | method: POST                                   |           |
      | path: /auth/refresh                            |           |
      | headers:                                       |           |
      |   Cookie: directus_session_token=<own-session> |           |
      | payload:                                       |           |
      |   mode: session                                |           |
      | remember_session: refreshed-session            |           |
      | as: <refreshed-session>                        | code: 204 |+
      | method: POST                                   |           |
      | path: /users/me/emails                         |           |
      | payload:                                       |           |
      |   address: added-<run>@example.com             |           |
    And these mails were sent:
      | to                      | mail                               |
      | added-<run>@example.com | subject: Verify your email address |

  Scenario: a session reads how long its proof lasts, a static token reads none (230 A)
    Given the rows of directus_users:
      | id    | password                                                              |
      | <own> | $argon2id$v=19$m=1024,p=1,t=1$BcPsdrIsNpFpkpLtDh95FA$PyzvmEPs65/hmc0s |
    And the rows of directus_user_emails:
      | id            | user  | address               | primary |
      | <own-address> | <own> | own-<run>@example.com | true    |
    And the rows of directus_user_identities:
      | id          | user  | kind      | value                 | email         |
      | <own-proof> | <own> | mail-link | own-<run>@example.com | <own-address> |
    Then these requests get these responses:
      | request                        | response                          |
      | method: POST                   | code: 200                         |+
      | path: /auth/login/email        |                                   |
      | payload:                       |                                   |
      |   email: own-<run>@example.com |                                   |
      |   password: first-password     |                                   |
      |   mode: session                |                                   |
      | remember_session: own-session  |                                   |
      | as: <own-session>              | code: 200                         |+
      | method: GET                    | body:                             |
      | path: /auth/reauthenticate     |   data:                           |
      |                                |     expires: null                 |
      | as: <own-session>              | code: 204                         |+
      | method: POST                   |                                   |
      | path: /auth/reauthenticate     |                                   |
      | payload:                       |                                   |
      |   password: first-password     |                                   |
      | as: <own-session>              | code: 200                         |+
      | method: GET                    | body:                             |
      | path: /auth/reauthenticate     |   data:                           |
      |                                |     expires: !between [1, 300000] |
      | method: GET                    | code: 200                         |+
      | path: /auth/reauthenticate     | body:                             |
      |                                |   data:                           |
      |                                |     expires: null                 |
      | as: public                     | code: 401                         |+
      | method: GET                    | body:                             |
      | path: /auth/reauthenticate     |   errors:                         |
      |                                |     - message: >-                 |
      |                                |         Invalid user credentials. |

  Scenario: a refresh token logged out refreshes no session
    Given the rows of directus_users:
      | id    |
      | <own> |
    And the rows of directus_sessions:
      | token        | user  | expires              |
      | logout-<run> | <own> | 2100-01-01T00:00:00Z |
    Then these requests get these responses:
      | request                       | response                          |
      | method: POST                  | code: 204                         |+
      | path: /auth/logout            |                                   |
      | payload:                      |                                   |
      |   refresh_token: logout-<run> |                                   |
      |   mode: json                  |                                   |
      | method: POST                  | code: 401                         |+
      | path: /auth/refresh           | body:                             |
      | payload:                      |   errors:                         |
      |   refresh_token: logout-<run> |     - message: >-                 |
      |   mode: json                  |         Invalid user credentials. |
