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
      |     - id: <self-address>              |           |
      |       address: self-<run>@example.com |           |
      |       identities:                     |           |
      |         - kind: mail-link             |           |
      |           value: <self-address>       |           |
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
      |   password: user-password            |                              |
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
      | 2       | directus_settings        | 1      | 0      | 0      | 0      | 0    |
      | 2       | directus_user_emails     | 2      | 0      | 0      | 0      | 0    |
      | 2       | directus_user_identities | 2      | 0      | 0      | 0      | 0    |
      | 2       | directus_users           | 5      | 0      | 1      | 0      | 0    |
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
      | id            | user  | address               | contact |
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
      |     - emails.contact                 |         identities: []             |
      |                                      |         contact: true              |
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
      | id            | user  | address               | contact |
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
      |     - emails.contact                 |         identities:                  |
      |   deep:                              |           - kind: mail-link          |
      |     emails:                          |         contact: false               |
      |       _sort: address                 |       - address: >-                  |
      |                                      |           own-<run>@example.com      |
      |                                      |         identities:                  |
      |                                      |           - kind: mail-link          |
      |                                      |         contact: true                |

  Scenario: an address is flagged contact, then removed down to the last
    Given the rows of directus_users:
      | id      | password                                                              |
      | <own>   | $argon2id$v=19$m=1024,p=1,t=1$BcPsdrIsNpFpkpLtDh95FA$PyzvmEPs65/hmc0s |
      | <other> | $argon2id$v=19$m=1024,p=1,t=1$BcPsdrIsNpFpkpLtDh95FA$PyzvmEPs65/hmc0s |
    And the rows of directus_user_emails:
      | id            | user    | address                 | contact |
      | <own-address> | <own>   | own-<run>@example.com   | true    |
      | <added>       | <own>   | added-<run>@example.com | false   |
      | <foreign>     | <other> | other-<run>@example.com | true    |
    And the rows of directus_user_identities:
      | id              | user    | kind      | value         | email         |
      | <own-proof>     | <own>   | mail-link | <own-address> | <own-address> |
      | <added-proof>   | <own>   | mail-link | <added>       | <added>       |
      | <foreign-proof> | <other> | mail-link | <foreign>     | <foreign>     |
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
      |   contact: true                      |         Invalid user credentials.    |
      | as: <own-session>                    | code: 400                            |+
      | method: PATCH                        | body:                                |
      | path: /users/me/emails/<added>       |   errors:                            |
      | payload:                             |     - message: >-                    |
      |   contact: 'true'                    |         Invalid payload. "contact"   |
      |                                      |         must be a boolean.           |
      | as: <own-session>                    | code: 403                            |+
      | method: PATCH                        | body:                                |
      | path: /users/me/emails/<added>       |   errors:                            |
      | payload:                             |     - message: >-                    |
      |   contact: true                      |         Confirm it is you again      |
      |                                      |         first.                       |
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
      | method: PATCH                        | body:                                |
      | path: /users/me/emails/<foreign>     |   errors:                            |
      | payload:                             |     - message: >-                    |
      |   contact: true                      |         The address "<foreign>"      |
      |                                      |         isn't one of the account's   |
      | as: <own-session>                    | code: 400                            |+
      | method: PATCH                        | body:                                |
      | path: /users/me/emails/<own-address> |   errors:                            |
      | payload:                             |     - message: >-                    |
      |   contact: false                     |         Invalid payload. The address |
      |                                      |         "<own-address>" is the       |
      |                                      |         account's contact address:   |
      |                                      |         flag another one contact     |
      |                                      |         instead.                     |
      | as: <own-session>                    | code: 204                            |+
      | method: PATCH                        |                                      |
      | path: /users/me/emails/<added>       |                                      |
      | payload: {}                          |                                      |
      | as: <own-session>                    | code: 204                            |+
      | method: PATCH                        |                                      |
      | path: /users/me/emails/<added>       |                                      |
      | payload:                             |                                      |
      |   contact: true                      |                                      |
      | method: GET                          | code: 200                            |+
      | path: /users/<own>                   | body:                                |
      | query:                               |   data:                              |
      |   fields:                            |     emails:                          |
      |     - emails.id                      |       - id: <added>                  |
      |     - emails.contact                 |         contact: true                |
      |   deep:                              |       - id: <own-address>            |
      |     emails:                          |         contact: false               |
      |       _sort: address                 |                                      |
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
      |                                      |         contact address: flag        |
      |                                      |         another one contact first.   |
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

  Scenario: an address flagged contact in a users PATCH unflags the account's other
    Given the rows of directus_users:
      | id    |
      | <own> |
    And the rows of directus_user_emails:
      | id            | user  | address                 | contact |
      | <own-address> | <own> | own-<run>@example.com   | true    |
      | <added>       | <own> | added-<run>@example.com | false   |
    And the rows of directus_user_identities:
      | id            | user  | kind      | value         | email         |
      | <own-proof>   | <own> | mail-link | <own-address> | <own-address> |
      | <added-proof> | <own> | mail-link | <added>       | <added>       |
    Then these requests get these responses:
      | request               | response                  |
      | method: PATCH         | code: 200                 |+
      | path: /users/<own>    |                           |
      | payload:              |                           |
      |   emails:             |                           |
      |     update:           |                           |
      |       - id: <added>   |                           |
      |         contact: true |                           |
      | method: GET           | code: 200                 |+
      | path: /users/<own>    | body:                     |
      | query:                |   data:                   |
      |   fields:             |     emails:               |
      |     - emails.id       |       - id: <added>       |
      |     - emails.contact  |         contact: true     |
      |   deep:               |       - id: <own-address> |
      |     emails:           |         contact: false    |
      |       _sort: address  |                           |

  Scenario: an account's addresses hold exactly one flagged contact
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
      |                                          |         one of them "contact".       |
      | method: POST                             | code: 400                            |+
      | path: /users                             | body:                                |
      | payload:                                 |   errors:                            |
      |   emails:                                |     - message: >-                    |
      |     - address: both-<run>@example.com    |         Invalid payload. An account  |
      |       contact: true                      |         flags only one of its        |
      |     - address: both2-<run>@example.com   |         addresses "contact".         |
      |       contact: true                      |                                      |
      | method: POST                             | code: 200                            |+
      | path: /users                             |                                      |
      | payload:                                 |                                      |
      |   id: <single>                           |                                      |
      |   emails:                                |                                      |
      |     - address: single-<run>@example.com  |                                      |
      |       contact: false                     |                                      |
      | method: GET                              | code: 200                            |+
      | path: /users/<single>                    | body:                                |
      | query:                                   |   data:                              |
      |   fields: emails.contact                 |     emails:                          |
      |                                          |       - contact: true                |
      | method: PATCH                            | code: 200                            |+
      | path: /users/<empty>                     |                                      |
      | payload:                                 |                                      |
      |   emails:                                |                                      |
      |     create:                              |                                      |
      |       - address: first-<run>@example.com |                                      |
      | method: GET                              | code: 200                            |+
      | path: /users/<empty>                     | body:                                |
      | query:                                   |   data:                              |
      |   fields: emails.contact                 |     emails:                          |
      |                                          |       - contact: true                |

  Scenario: a new address flagged contact beside the account's contact is refused
    Given the rows of directus_users:
      | id    |
      | <own> |
    And the rows of directus_user_emails:
      | id            | user  | address               | contact |
      | <own-address> | <own> | own-<run>@example.com | true    |
    Then these requests get these responses:
      | request                                   | response                            |
      | method: PATCH                             | code: 400                           |+
      | path: /users/<own>                        | body:                               |
      | payload:                                  |   errors:                           |
      |   emails:                                 |     - message: >-                   |
      |     create:                               |         Invalid payload. An account |
      |       - address: second-<run>@example.com |         flags only one of its       |
      |         contact: true                     |         addresses "contact".        |
      | method: PATCH                             | code: 400                           |+
      | path: /users/<own>                        | body:                               |
      | payload:                                  |   errors:                           |
      |   emails:                                 |     - message: >-                   |
      |     - id: <own-address>                   |         Invalid payload. An account |
      |     - address: listed-<run>@example.com   |         flags only one of its       |
      |       contact: true                       |         addresses "contact".        |
      | method: GET                               | code: 200                           |+
      | path: /users/<own>                        | body:                               |
      | query:                                    |   data:                             |
      |   fields:                                 |     emails:                         |
      |     - emails.id                           |       - id: <own-address>           |
      |     - emails.contact                      |         contact: true               |

  Scenario: a users PATCH emptying the addresses is refused by the address rule
    Given the rows of directus_users:
      | id    |
      | <own> |
    And the rows of directus_user_emails:
      | id            | user  | address               | contact |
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
      |                                      |         account's contact address:     |
      |                                      |         flag another one contact       |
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
      |     - id: <password-address>              |           |
      |       address: password-<run>@example.com |           |
      |       identities:                         |           |
      |         - kind: mail-link                 |           |
      |           value: <password-address>       |           |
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

  Scenario: an account's own token write asks for a fresh proof (314 A)
    Given the rows of directus_policies:
      | id            | name       | app_access | admin_access |
      | <self-policy> | self-<run> | true       | true         |
    And the rows of directus_users:
      | id     | token        |
      | <self> | <self-token> |
      | <bob>  | <bob-token>  |
    And the rows of directus_access:
      | id            | user   | policy        |
      | <self-access> | <self> | <self-policy> |
    Then these requests get these responses:
      | request                        | response                               |
      | as: <self-token>               | code: 403                              |+
      | method: PATCH                  | body:                                  |
      | path: /users/me                |   errors:                              |
      | payload:                       |     - message: >-                      |
      |   token: thief-<run>           |         Confirm it is you again first. |
      | as: <self-token>               | code: 403                              |+
      | method: PATCH                  | body:                                  |
      | path: /users/<self>            |   errors:                              |
      | payload:                       |     - message: >-                      |
      |   token: null                  |         Confirm it is you again first. |
      | as: <self-token>               | code: 200                              |+
      | method: POST                   | body:                                  |
      | path: /graphql/system          |   errors:                              |
      | payload:                       |     - message: >-                      |
      |   query: >-                    |         Confirm it is you again first. |
      |     mutation {                 |                                        |
      |     update_users_me(data: {    |                                        |
      |     token: "thief-<run>" })    |                                        |
      |     { id } }                   |                                        |
      | as: <self-token>               | code: 200                              |+
      | method: PATCH                  | body:                                  |
      | path: /users/<bob>             |   data:                                |
      | query:                         |     id: <bob>                          |
      |   fields: id                   |                                        |
      | payload:                       |                                        |
      |   token: bob-<run>             |                                        |
      | as: bob-<run>                  | code: 200                              |+
      | method: GET                    | body:                                  |
      | path: /users/me                |   data:                                |
      | query:                         |     id: <bob>                          |
      |   fields: id                   |                                        |

  Scenario: enabling TFA takes the password or a fresh proof (313 A)
    Given the rows of directus_policies:
      | id           | name      | app_access | admin_access |
      | <app-policy> | app-<run> | true       | false        |
    And the rows of directus_permissions:
      | policy       | collection     | action | fields     |
      | <app-policy> | directus_users | update | tfa_secret |
    And the rows of directus_users:
      | id    | token       | password                                      |
      | <ada> | <ada-token> | $argon2id$v=19$m=8,p=1,t=1$c2FsdC1hZGE$SfMMLg |
    And the rows of directus_access:
      | id           | user  | policy       |
      | <ada-access> | <ada> | <app-policy> |
    And the rows of directus_user_emails:
      | id        | user  | address               | contact |
      | <address> | <ada> | ada-<run>@example.com | true    |
    And the rows of directus_user_identities:
      | id      | user  | kind      | value     | email     |
      | <proof> | <ada> | mail-link | <address> | <address> |
    Then these requests get these responses:
      | request                       | response                               |
      | as: <ada-token>               | code: 403                              |+
      | method: POST                  | body:                                  |
      | path: /users/me/tfa/enable    |   errors:                              |
      | payload:                      |     - message: >-                      |
      |   secret: JBSWY3DPEHPK3PXP    |         Confirm it is you again first. |
      |   otp: !totp JBSWY3DPEHPK3PXP |                                        |
      | as: <ada-token>               | code: 200                              |+
      | method: POST                  | body:                                  |
      | path: /graphql/system         |   errors:                              |
      | payload:                      |     - message: >-                      |
      |   query: >-                   |         Confirm it is you again first. |
      |     mutation {                |                                        |
      |     users_me_tfa_enable(      |                                        |
      |     secret: "x",              |                                        |
      |     otp: "000000") }          |                                        |
      | as: <ada-token>               | code: 401                              |+
      | method: POST                  | body:                                  |
      | path: /users/me/tfa/enable    |   errors:                              |
      | payload:                      |     - message: >-                      |
      |   secret: JBSWY3DPEHPK3PXP    |         Invalid user credentials.      |
      |   otp: !totp JBSWY3DPEHPK3PXP |                                        |
      |   password: wrong-password    |                                        |
      | method: GET                   | code: 200                              |+
      | path: /users/<ada>            | body:                                  |
      | query:                        |   data:                                |
      |   fields: tfa_secret          |     tfa_secret: null                   |
      | as: <ada-token>               | code: 204                              |+
      | method: POST                  |                                        |
      | path: /users/me/tfa/enable    |                                        |
      | payload:                      |                                        |
      |   secret: JBSWY3DPEHPK3PXP    |                                        |
      |   otp: !totp JBSWY3DPEHPK3PXP |                                        |
      |   password: first-password    |                                        |

  Scenario: TFA waits until the contact address is verified (329 A)
    # Another verified address of the account is not enough
    Given the rows of directus_users:
      | id      | token         | password                                      |
      | <squat> | <squat-token> | $argon2id$v=19$m=8,p=1,t=1$c2FsdC1hZGE$SfMMLg |
    And the rows of directus_user_emails:
      | id        | user    | address                  | contact |
      | <contact> | <squat> | squat-<run>@example.com  | true    |
      | <second>  | <squat> | second-<run>@example.com | false   |
    And the rows of directus_user_identities:
      | id      | user    | kind      | value    | email    |
      | <proof> | <squat> | mail-link | <second> | <second> |
    Then these requests get these responses:
      | request                       | response                             |
      | as: <squat-token>             | code: 400                            |+
      | method: POST                  | body:                                |
      | path: /users/me/tfa/generate  |   errors:                            |
      | payload:                      |     - message: >-                    |
      |   password: first-password    |         Invalid payload. Verify your |
      |                               |         contact address before       |
      |                               |         enabling TFA.                |
      | as: <squat-token>             | code: 400                            |+
      | method: POST                  | body:                                |
      | path: /users/me/tfa/enable    |   errors:                            |
      | payload:                      |     - message: >-                    |
      |   secret: JBSWY3DPEHPK3PXP    |         Invalid payload. Verify your |
      |   otp: !totp JBSWY3DPEHPK3PXP |         contact address before       |
      |   password: first-password    |         enabling TFA.                |
      | as: <squat-token>             | code: 200                            |+
      | method: POST                  | body:                                |
      | path: /graphql/system         |   errors:                            |
      | payload:                      |     - message: >-                    |
      |   query: >-                   |         Invalid payload. Verify your |
      |     mutation {                |         contact address before       |
      |     users_me_tfa_generate(    |         enabling TFA.                |
      |     password:                 |                                      |
      |     "first-password")         |                                      |
      |     { secret } }              |                                      |
      | as: <squat-token>             | code: 200                            |+
      | method: POST                  | body:                                |
      | path: /graphql/system         |   errors:                            |
      | payload:                      |     - message: >-                    |
      |   query: >-                   |         Invalid payload. Verify your |
      |     mutation {                |         contact address before       |
      |     users_me_tfa_enable(      |         enabling TFA.                |
      |     secret: "x",              |                                      |
      |     otp: "000000",            |                                      |
      |     password:                 |                                      |
      |     "first-password") }       |                                      |
      | method: GET                   | code: 200                            |+
      | path: /users/<squat>          | body:                                |
      | query:                        |   data:                              |
      |   fields: tfa_secret          |     tfa_secret: null                 |

  Scenario: TFA keeps an unverified address from turning contact (332 A)
    # The account verifies none: without TFA, its oldest address takes the flag
    Given the rows of directus_users:
      | id    | tfa_secret       |
      | <ada> | JBSWY3DPEHPK3PXP |
    And the rows of directus_user_emails:
      | id        | user  | address                   | contact | date_created |
      | <second>  | <ada> | second-<run>@example.com  | false   | 2026-01-01   |
      | <contact> | <ada> | contact-<run>@example.com | true    | 2026-01-02   |
    And the rows of directus_sessions:
      | token     | user  | login_id | expires              | last_reauthentication |
      | ada-<run> | <ada> | <login>  | 2100-01-01T00:00:00Z | 2100-01-01T00:00:00Z  |
    Then these requests get these responses:
      | request                              | response                             |
      | as: !jwt                             | code: 400                            |+
      |   id: <ada>                          | body:                                |
      |   role: null                         |   errors:                            |
      |   app_access: true                   |     - message: >-                    |
      |   admin_access: false                |         Invalid payload. The address |
      |   session: ada-<run>                 |         "<second>" is not verified.  |
      | method: PATCH                        |                                      |
      | path: /users/me/emails/<second>      |                                      |
      | payload:                             |                                      |
      |   contact: true                      |                                      |
      | method: PATCH                        | code: 400                            |+
      | path: /users/<ada>                   | body:                                |
      | payload:                             |   errors:                            |
      |   emails:                            |     - message: >-                    |
      |     update:                          |         Invalid payload. The address |
      |       - id: <second>                 |         "<second>" is not verified.  |
      |         contact: true                |                                      |
      | method: POST                         | code: 200                            |+
      | path: /graphql/system                | body:                                |
      | payload:                             |   errors:                            |
      |   query: >-                          |     - message: >-                    |
      |     mutation {                       |         Invalid payload. The address |
      |     update_users_item(               |         "<second>" is not verified.  |
      |     id: "<ada>",                     |                                      |
      |     data: { emails: [                |                                      |
      |     { id: "<contact>" },             |                                      |
      |     { id: "<second>",                |                                      |
      |     contact: true }] })              |                                      |
      |     { id } }                         |                                      |
      | method: POST                         | code: 400                            |+
      | path: >-                             | body:                                |
      |   /utils/import/directus_user_emails |   errors:                            |
      | file:                                |     - message: >-                    |
      |   name: emails.json                  |         Invalid payload. The address |
      |   content: >-                        |         "<second>" is not verified.  |
      |     [{ "id": "<second>",             |                                      |
      |     "user": "<ada>",                 |                                      |
      |     "contact": true }]               |                                      |
      | as: !jwt                             | code: 204                            |+
      |   id: <ada>                          |                                      |
      |   role: null                         |                                      |
      |   app_access: true                   |                                      |
      |   admin_access: false                |                                      |
      |   session: ada-<run>                 |                                      |
      | method: PATCH                        |                                      |
      | path: /users/me/emails/<contact>     |                                      |
      | payload:                             |                                      |
      |   contact: true                      |                                      |
      | method: GET                          | code: 200                            |+
      | path: /users/<ada>                   | body:                                |
      | query:                               |   data:                              |
      |   fields: contact_email              |     contact_email: >-                |
      |                                      |       contact-<run>@example.com      |

  Scenario: every update moving the contact flag asks a recent proof (460 A)
    Given the rows of directus_policies:
      | id           | name      | app_access | admin_access |
      | <app-policy> | app-<run> | true       | false        |
    And the rows of directus_permissions:
      | policy       | collection           | action | fields  |
      | <app-policy> | directus_users       | update | emails  |
      | <app-policy> | directus_user_emails | update | contact |
    And the rows of directus_users:
      | id    | password                                      |
      | <ada> | $argon2id$v=19$m=8,p=1,t=1$c2FsdC1hZGE$SfMMLg |
    And the rows of directus_access:
      | id           | user  | policy       |
      | <ada-access> | <ada> | <app-policy> |
    And the rows of directus_user_emails:
      | id     | user  | address               | contact |
      | <work> | <ada> | ada-<run>@example.com | true    |
      | <home> | <ada> | ada-<run>@example.org | false   |
    And the rows of directus_user_identities:
      | id           | user  | kind      | value  | email  |
      | <work-proof> | <ada> | mail-link | <work> | <work> |
      | <home-proof> | <ada> | mail-link | <home> | <home> |
    And the rows of directus_sessions:
      | token     | user  | login_id | expires              | last_reauthentication |
      | ada-<run> | <ada> | <login>  | 2100-01-01T00:00:00Z | 2000-01-01T00:00:00Z  |
    Then these requests get these responses:
      | request                               | response                            |
      | as: !jwt                              | code: 403                           |+
      |   id: <ada>                           | body:                               |
      |   role: null                          |   errors:                           |
      |   app_access: true                    |     - message: >-                   |
      |   admin_access: false                 |         Confirm it is you again     |
      |   session: ada-<run>                  |         first.                      |
      | method: PATCH                         |       extensions:                   |
      | path: /users/<ada>                    |         code: >-                    |
      | payload:                              |           REAUTHENTICATION_REQUIRED |
      |   emails:                             |                                     |
      |     update:                           |                                     |
      |       - id: <home>                    |                                     |
      |         contact: true                 |                                     |
      | as: !jwt                              | code: 200                           |+
      |   id: <ada>                           | body:                               |
      |   role: null                          |   errors:                           |
      |   app_access: true                    |     - message: >-                   |
      |   admin_access: false                 |         Confirm it is you again     |
      |   session: ada-<run>                  |         first.                      |
      | method: POST                          |       extensions:                   |
      | path: /graphql/system                 |         code: >-                    |
      | payload:                              |           REAUTHENTICATION_REQUIRED |
      |   query: >-                           |                                     |
      |     mutation {                        |                                     |
      |     update_user_emails_item(          |                                     |
      |     id: "<home>",                     |                                     |
      |     data: { contact: true })          |                                     |
      |     { id } }                          |                                     |
      | method: GET                           | code: 200                           |+
      | path: /users/<ada>                    | body:                               |
      | query:                                |   data:                             |
      |   fields:                             |     contact_email: >-               |
      |     - contact_email                   |       ada-<run>@example.com         |

  Scenario: removing an identity ends the sessions logged in through it
    Given the rows of directus_users:
      | id    | password                                                              |
      | <own> | $argon2id$v=19$m=1024,p=1,t=1$BcPsdrIsNpFpkpLtDh95FA$PyzvmEPs65/hmc0s |
    And the rows of directus_user_emails:
      | id            | user  | address               | contact |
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
      |     contact: false })                    |                                    |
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
      | id      | user  | address                 | contact |
      | <spare> | <own> | spare-<run>@example.com | false   |
    And the rows of directus_user_identities:
      | id            | user  | kind      | value         | email   |
      | <sso>         | <own> | github    | octocat-<run> |         |
      | <spare-proof> | <own> | mail-link | <spare>       | <spare> |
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
      |     contact: false })                    |                                  |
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
      |     contact: false })                    |                                  |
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

  Scenario: a revision of a user, an address or an identity is never reverted (80 C, 249)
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
      | method: GET                                         | code: 200 |+
      | path: /revisions                                    |           |
      | query:                                              |           |
      |   fields: id                                        |           |
      |   filter[collection][_eq]: directus_users           |           |
      |   filter[item][_eq]: <user>                         |           |
      | remember: user-revision                             |           |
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
      | method: POST                            | code: 400                            |+
      | path: /utils/revert/<user-revision>     | body:                                |
      |                                         |   errors:                            |
      |                                         |     - message: >-                    |
      |                                         |         Invalid payload. A user      |
      |                                         |         revision can't be reverted.  |

  Scenario: the user page lists an identity by its address (252 B)
    Then these requests get these responses:
      | request                                 | response                    |
      | method: GET                             | code: 200                   |+
      | path: /fields/directus_users/identities | body:                       |
      |                                         |   data:                     |
      |                                         |     meta:                   |
      |                                         |       options:              |
      |                                         |         template: >-        |
      |                                         |           {{kind}}:         |
      |                                         |           {{email.address}} |

  Scenario: an address takes neither who verified it nor when (246 A)
    Given the rows of directus_users:
      | id     |
      | <user> |
    And the rows of directus_user_emails:
      | id      | user   | address                 | contact |
      | <first> | <user> | first-<run>@example.com | true    |
    Then these requests get these responses:
      | request                                 | response                              |
      | method: PATCH                           | code: 400                             |+
      | path: /users/<user>                     | body:                                 |
      | payload:                                |   errors:                             |
      |   emails:                               |     - message: >-                     |
      |     create:                             |         Invalid payload. An identity  |
      |       - address: date-<run>@example.com |         verifies an address: send its |
      |         date_verified: >-               |         "mail-link" identity instead. |
      |           2026-01-01T00:00:00.000Z      |                                       |
      | method: PATCH                           | code: 400                             |+
      | path: /users/<user>                     | body:                                 |
      | payload:                                |   errors:                             |
      |   emails:                               |     - message: >-                     |
      |     create:                             |         Invalid payload. An identity  |
      |       - address: sign-<run>@example.com |         verifies an address: send its |
      |         user_verified: <user>           |         "mail-link" identity instead. |

  Scenario: an unverified address is flagged contact only as the oldest of none verified
    Given the rows of directus_users:
      | id         |
      | <holder>   |
      | <newcomer> |
    And the rows of directus_user_emails:
      | id     | user       | address                | contact | date_created |
      | <kept> | <holder>   | kept-<run>@example.com | true    | 2026-01-01   |
      | <pend> | <holder>   | pend-<run>@example.com | false   | 2026-01-02   |
      | <old>  | <newcomer> | old-<run>@example.com  | false   | 2026-01-01   |
      | <new>  | <newcomer> | new-<run>@example.com  | true    | 2026-01-02   |
    And the rows of directus_user_identities:
      | id           | user     | kind      | value  | email  |
      | <kept-proof> | <holder> | mail-link | <kept> | <kept> |
    Then these requests get these responses:
      | request                 | response                             |
      | method: PATCH           | code: 400                            |+
      | path: /users/<holder>   | body:                                |
      | payload:                |   errors:                            |
      |   emails:               |     - message: >-                    |
      |     update:             |         Invalid payload. The address |
      |       - id: <pend>      |         "<pend>" is not verified.    |
      |         contact: true   |                                      |
      | method: PATCH           | code: 200                            |+
      | path: /users/<newcomer> |                                      |
      | payload:                |                                      |
      |   emails:               |                                      |
      |     update:             |                                      |
      |       - id: <old>       |                                      |
      |         contact: true   |                                      |
      | method: PATCH           | code: 400                            |+
      | path: /users/<newcomer> | body:                                |
      | payload:                |   errors:                            |
      |   emails:               |     - message: >-                    |
      |     update:             |         Invalid payload. The address |
      |       - id: <new>       |         "<new>" is not verified.     |
      |         contact: true   |                                      |
      | method: GET             | code: 200                            |+
      | path: /users/<newcomer> | body:                                |
      | query:                  |   data:                              |
      |   fields:               |     emails:                          |
      |     - emails.address    |       - address: >-                  |
      |     - emails.contact    |           new-<run>@example.com      |
      |   deep:                 |         contact: false               |
      |     emails:             |       - address: >-                  |
      |       _sort: address    |           old-<run>@example.com      |
      |                         |         contact: true                |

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
      | id            | user  | address               | contact |
      | <own-address> | <own> | own-<run>@example.com | true    |
    And the rows of directus_user_identities:
      | id          | user  | kind      | value         | email         |
      | <own-proof> | <own> | mail-link | <own-address> | <own-address> |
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
      | id            | user  | address               | contact |
      | <own-address> | <own> | own-<run>@example.com | true    |
    And the rows of directus_user_identities:
      | id          | user  | kind      | value         | email         |
      | <own-proof> | <own> | mail-link | <own-address> | <own-address> |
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

  Scenario: a password proves its user again, a request without one or none is refused
    Given the rows of directus_users:
      | id    | token       | password                                      |
      | <own> | <own-token> | $argon2id$v=19$m=8,p=1,t=1$c2FsdC1hZGE$SfMMLg |
    Then these requests get these responses:
      | request                    | response                                 |
      | as: public                 | code: 401                                |+
      | method: POST               | body:                                    |
      | path: /auth/reauthenticate |   errors:                                |
      | payload:                   |     - message: Invalid user credentials. |
      |   password: first-password |                                          |
      | as: <own-token>            | code: 400                                |+
      | method: POST               | body:                                    |
      | path: /auth/reauthenticate |   errors:                                |
      | payload:                   |     - message: >-                        |
      |   password: ''             |         Invalid payload.                 |
      |                            |         "password" is                    |
      |                            |         required.                        |
      | as: <own-token>            | code: 400                                |+
      | method: POST               | body:                                    |
      | path: /auth/reauthenticate |   errors:                                |
      |                            |     - message: >-                        |
      |                            |         Invalid payload.                 |
      |                            |         "password" is                    |
      |                            |         required.                        |

  Scenario: an account with TFA proves its user with its password and its OTP (453 A)
    Given the rows of directus_users:
      | id    | password                                      | tfa_secret       |
      | <own> | $argon2id$v=19$m=8,p=1,t=1$c2FsdC1hZGE$SfMMLg | JBSWY3DPEHPK3PXP |
    And the rows of directus_sessions:
      | token     | user  | login_id | expires              |
      | own-<run> | <own> | <login>  | 2100-01-01T00:00:00Z |
    Then these requests get these responses:
      | request                       | response                         |
      | as: !jwt                      | code: 401                        |+
      |   id: <own>                   | body:                            |
      |   role: null                  |   errors:                        |
      |   app_access: true            |     - message: Invalid user OTP. |
      |   admin_access: false         |       extensions:                |
      |   session: own-<run>          |         code: INVALID_OTP        |
      | method: POST                  |                                  |
      | path: /auth/reauthenticate    |                                  |
      | payload:                      |                                  |
      |   password: first-password    |                                  |
      | as: !jwt                      | code: 401                        |+
      |   id: <own>                   | body:                            |
      |   role: null                  |   errors:                        |
      |   app_access: true            |     - message: Invalid user OTP. |
      |   admin_access: false         |       extensions:                |
      |   session: own-<run>          |         code: INVALID_OTP        |
      | method: POST                  |                                  |
      | path: /auth/reauthenticate    |                                  |
      | payload:                      |                                  |
      |   password: first-password    |                                  |
      |   otp: 'abcdef'               |                                  |
      | as: !jwt                      | code: 204                        |+
      |   id: <own>                   |                                  |
      |   role: null                  |                                  |
      |   app_access: true            |                                  |
      |   admin_access: false         |                                  |
      |   session: own-<run>          |                                  |
      | method: POST                  |                                  |
      | path: /auth/reauthenticate    |                                  |
      | payload:                      |                                  |
      |   password: first-password    |                                  |
      |   otp: !totp JBSWY3DPEHPK3PXP |                                  |

  Scenario: a login in cookie mode proves its user for the session of its cookie (156 A)
    # Its access token names no session, the refresh cookie beside it does
    Given the rows of directus_users:
      | id    | password                                      |
      | <own> | $argon2id$v=19$m=8,p=1,t=1$c2FsdC1hZGE$SfMMLg |
    And the rows of directus_sessions:
      | token         | user  | login_id | expires              |
      | refresh-<run> | <own> | <login>  | 2100-01-01T00:00:00Z |
    Then these requests get these responses:
      | request                                  | response                          |
      | as: !jwt                                 | code: 204                         |+
      |   id: <own>                              |                                   |
      |   role: null                             |                                   |
      |   app_access: false                      |                                   |
      |   admin_access: false                    |                                   |
      | method: POST                             |                                   |
      | path: /auth/reauthenticate               |                                   |
      | headers:                                 |                                   |
      |   Cookie: >-                             |                                   |
      |     directus_refresh_token=refresh-<run> |                                   |
      | payload:                                 |                                   |
      |   password: first-password               |                                   |
      | as: !jwt                                 | code: 200                         |+
      |   id: <own>                              | body:                             |
      |   role: null                             |   data:                           |
      |   app_access: false                      |     expires: !between [1, 300000] |
      |   admin_access: false                    |                                   |
      | method: GET                              |                                   |
      | path: /auth/reauthenticate               |                                   |
      | headers:                                 |                                   |
      |   Cookie: >-                             |                                   |
      |     directus_refresh_token=refresh-<run> |                                   |
      | as: !jwt                                 | code: 200                         |+
      |   id: <own>                              | body:                             |
      |   role: null                             |   data:                           |
      |   app_access: false                      |     expires: null                 |
      |   admin_access: false                    |                                   |
      | method: GET                              |                                   |
      | path: /auth/reauthenticate               |                                   |

  Scenario: enabling TFA again says it is set, the password alone checked (465 A)
    Given the rows of directus_users:
      | id    | token | password                                      | tfa_secret       |
      | <ivo> | <tok> | $argon2id$v=19$m=8,p=1,t=1$c2FsdC1hZGE$SfMMLg | JBSWY3DPEHPK3PXP |
    Then these requests get these responses:
      | request                       | response                         |
      | as: <tok>                     | code: 400                        |+
      | method: POST                  | body:                            |
      | path: /users/me/tfa/enable    |   errors:                        |
      | payload:                      |     - message: >-                |
      |   password: first-password    |         Invalid payload. TFA     |
      |   secret: KRSXG5CTMVRXEZLU    |         Secret is already set    |
      |   otp: !totp KRSXG5CTMVRXEZLU |         for this user.           |
      |                               |       extensions:                |
      |                               |         code: INVALID_PAYLOAD    |

  Scenario: an account without a contact address enables no TFA
    Given the rows of directus_users:
      | id    | token       | password                                      |
      | <own> | <own-token> | $argon2id$v=19$m=8,p=1,t=1$c2FsdC1hZGE$SfMMLg |
    Then these requests get these responses:
      | request                      | response                 |
      | as: <own-token>              | code: 400                |+
      | method: POST                 | body:                    |
      | path: /users/me/tfa/generate |   errors:                |
      | payload:                     |     - message: >-        |
      |   password: first-password   |         Invalid payload. |
      |                              |         User must have a |
      |                              |         valid email to   |
      |                              |         enable TFA.      |

  Scenario: an admin reads one auth event by its id
    Given the rows of directus_users:
      | id    |
      | <own> |
    And the rows of directus_auth_events:
      | event       | address               | to_user | user_created |
      | address_add | ada-<run>@example.com | <own>   | <own>        |
    Then these requests get these responses:
      | request                          | response                                    |
      | method: GET                      | code: 200                                   |+
      | path: /auth-events               | body:                                       |
      | query:                           |   data:                                     |
      |   fields: id,address             |     - address: ada-<run>@example.com        |
      |   filter:                        |                                             |
      |     to_user:                     |                                             |
      |       _eq: <own>                 |                                             |
      | remember: added-event            |                                             |
      | method: GET                      | code: 200                                   |+
      | path: /auth-events/<added-event> | body:                                       |
      | query:                           |   data:                                     |
      |   fields: event,address,to_user  |     event: address_add                      |
      |                                  |     address: ada-<run>@example.com          |
      |                                  |     to_user: <own>                          |
      | as: public                       | code: 403                                   |+
      | method: GET                      | body:                                       |
      | path: /auth-events/<added-event> |   errors:                                   |
      |                                  |     - message: >-                           |
      |                                  |         You don't have permission to access |
      |                                  |         collection "directus_auth_events"   |
      |                                  |         or it does not exist. Queried in    |
      |                                  |         root.                               |

  Scenario: a password login is logged with its browser and its origin
    Given the rows of directus_users:
      | id    | password                                      |
      | <own> | $argon2id$v=19$m=8,p=1,t=1$c2FsdC1hZGE$SfMMLg |
    And the rows of directus_user_emails:
      | id     | user  | address               | contact |
      | <home> | <own> | own-<run>@example.com | true    |
    Then these requests get these responses:
      | request                            | response                              |
      | as: public                         | code: 200                             |+
      | method: POST                       |                                       |
      | path: /auth/login/email            |                                       |
      | headers:                           |                                       |
      |   User-Agent: Firefox/140          |                                       |
      |   Origin: https://app.example.com  |                                       |
      | payload:                           |                                       |
      |   email: own-<run>@example.com     |                                       |
      |   password: first-password         |                                       |
      | method: GET                        | code: 200                             |+
      | path: /activity                    | body:                                 |
      | query:                             |   data:                               |
      |   fields: action,user_agent,origin |     - action: login                   |
      |   filter:                          |       user_agent: Firefox/140         |
      |     user:                          |       origin: https://app.example.com |
      |       _eq: <own>                   |                                       |

  Scenario: an admin exports the auth events of an account
    Given the rows of directus_users:
      | id    |
      | <own> |
    And the rows of directus_auth_events:
      | event       | address               | to_user | user_created |
      | address_add | own-<run>@example.com | <own>   | <own>        |
    Then these requests get these responses:
      | request                                  | response                           |
      | method: POST                             | code: 204                          |+
      | path: /utils/export/directus_auth_events |                                    |
      | payload:                                 |                                    |
      |   format: json                           |                                    |
      |   query:                                 |                                    |
      |     fields:                              |                                    |
      |       - event                            |                                    |
      |       - address                          |                                    |
      |     filter:                              |                                    |
      |       to_user:                           |                                    |
      |         _eq: <own>                       |                                    |
      |   file:                                  |                                    |
      |     title: events-<run>                  |                                    |
      | method: GET                              | code: 200                          |+
      | path: /files                             | body:                              |
      | query:                                   |   data:                            |
      |   fields: id,title                       |     - title: events-<run>          |
      |   filter[title][_eq]: events-<run>       |                                    |
      |   filter[filename_disk][_nnull]: true    |                                    |
      | eventually: true                         |                                    |
      | remember: events_file                    |                                    |
      | method: GET                              | code: 200                          |+
      | path: /assets/<events_file>              | body:                              |
      |                                          |   - event: address_add             |
      |                                          |     address: own-<run>@example.com |

  Scenario: a session of a provider listed no more isn't refreshed, it logs out
    Given the rows of directus_users:
      | id    |
      | <own> |
    And the rows of directus_user_identities:
      | id     | user  | kind    | value     |
      | <gone> | <own> | retired | own-<run> |
    And the rows of directus_sessions:
      | token         | user  | identity | expires              |
      | refresh-<run> | <own> | <gone>   | 2100-01-01T00:00:00Z |
    Then these requests get these responses:
      | request                        | response                                 |
      | as: public                     | code: 503                                |+
      | method: POST                   | body:                                    |
      | path: /auth/refresh            |   errors:                                |
      | payload:                       |     - message: Invalid config.           |
      |   mode: json                   |                                          |
      |   refresh_token: refresh-<run> |                                          |
      | as: public                     | code: 204                                |+
      | method: POST                   |                                          |
      | path: /auth/logout             |                                          |
      | payload:                       |                                          |
      |   mode: json                   |                                          |
      |   refresh_token: refresh-<run> |                                          |
      | as: public                     | code: 401                                |+
      | method: POST                   | body:                                    |
      | path: /auth/refresh            |   errors:                                |
      | payload:                       |     - message: Invalid user credentials. |
      |   mode: json                   |                                          |
      |   refresh_token: refresh-<run> |                                          |
