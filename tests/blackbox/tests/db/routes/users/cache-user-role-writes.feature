Feature: A user's role, status and deletion purge the cache as today

  - Pins today's single-role contract (#746) before the memberships replace
    the role column: what a user write purges, and the statements it runs.
    A role change, or an invite into another role, sends no purged tags and
    the next read misses; a re-invite into the same role writes nothing. An
    accepted invitation verifies its address, which flushes the cache too
    (rule 94 A).
  - The feature runs against an instance of its own with the response cache
    on, in Redis, and `CACHE_AUTO_PURGE` scoped: a write names the pins it
    purged in `x-scoped-cache-purged-tags`, and a cached read tells a flush by
    its `x-cache-status`.
  - A Given states the database rows and the cached reads a scenario starts
    from; the rows are written straight into the database. An invited user is
    the row `/users/invite` writes today: a `directus_users` row with the
    `invited` status and the role it names.
  - A request authenticates as the admin, unless it names the token it sends
    `as`. `<run>` stands for a value unique to the scenario, and any other
    `<name>` for a uuid of its own. A response cell states the keys it checks.
  - `!jwt` signs its claims with the instance's secret, as Directus signs the
    invitation token it mails.
  - A header stated as a list matches its comma-separated values in any
    order: a user's deletion purges its cascades in no fixed order. A
    header stated as `null` is one the response does not send.

  Scenario: a user's name change keeps the cached read, a role change drops it
    Given the rows of directus_policies:
      | id              | name         | app_access | admin_access |
      | <reader-policy> | reader-<run> | false      | false        |
    And the rows of directus_permissions:
      | policy          | collection              | action | fields |
      | <reader-policy> | cache_user_rename_notes | read   | *      |
    And the rows of directus_roles:
      | id            | name         |
      | <first-role>  | first-<run>  |
      | <second-role> | second-<run> |
    And the rows of directus_access:
      | id              | role          | policy          |
      | <first-access>  | <first-role>  | <reader-policy> |
      | <second-access> | <second-role> | <reader-policy> |
    And the rows of directus_users:
      | id      | role         | token       |
      | <mover> | <first-role> | mover-<run> |
    And the rows of directus_user_emails:
      | id            | user    | address                 |
      | <mover-email> | <mover> | mover-<run>@example.com |
    And the rows of cache_user_rename_notes:
      | label |
      | v1    |
    And this read is cached:
      | request                              | response              |
      | as: mover-<run>                      | code: 200             |+
      | method: GET                          | headers:              |
      | path: /items/cache_user_rename_notes |   x-cache-status: HIT |
      | query:                               | body:                 |
      |   fields: label                      |   data:               |
      |                                      |     - label: v1       |
    Then these requests get these responses:
      | request                              | response                           |
      | method: PATCH                        | code: 200                          |+
      | path: /users/<mover>                 | headers:                           |
      | payload:                             |   x-scoped-cache-purged-tags: >-   |
      |   first_name: renamed                |     directus_users,                |
      |                                      |     directus_users:id=<mover>      |
      | as: mover-<run>                      | code: 200                          |+
      | method: GET                          | headers:                           |
      | path: /items/cache_user_rename_notes |   x-cache-status: HIT              |
      | query:                               | body:                              |
      |   fields: label                      |   data:                            |
      |                                      |     - label: v1                    |
      | method: PATCH                        | code: 200                          |+
      | path: /users/<mover>                 | headers:                           |
      | payload:                             |   x-scoped-cache-purged-tags: null |
      |   role: <second-role>                |                                    |
      | as: mover-<run>                      | code: 200                          |+
      | method: GET                          | headers:                           |
      | path: /items/cache_user_rename_notes |   x-cache-status: MISS             |
      | query:                               | body:                              |
      |   fields: label                      |   data:                            |
      |                                      |     - label: v1                    |
    And on postgres the requests ran these statements:
      | request | table                    | select | insert | update | delete | with |
      | 1       | directus_access          | 2      | 0      | 0      | 0      | 0    |
      | 1       | directus_activity        | 0      | 1      | 0      | 0      | 0    |
      | 1       | directus_revisions       | 0      | 1      | 0      | 0      | 0    |
      | 1       | directus_user_emails     | 2      | 0      | 0      | 0      | 0    |
      | 1       | directus_user_identities | 2      | 0      | 0      | 0      | 0    |
      | 1       | directus_users           | 3      | 0      | 1      | 0      | 0    |
      | 2       | directus_users           | 1      | 0      | 0      | 0      | 0    |
      | 3       | directus_access          | 3      | 0      | 0      | 0      | 0    |
      | 3       | directus_activity        | 0      | 1      | 0      | 0      | 0    |
      | 3       | directus_revisions       | 0      | 1      | 0      | 0      | 0    |
      | 3       | directus_roles           | 1      | 0      | 0      | 0      | 0    |
      | 3       | directus_user_emails     | 2      | 0      | 0      | 0      | 0    |
      | 3       | directus_user_identities | 2      | 0      | 0      | 0      | 0    |
      | 3       | directus_users           | 4      | 0      | 1      | 0      | 0    |
      | 4       | cache_user_rename_notes  | 1      | 0      | 0      | 0      | 0    |
      | 4       | directus_access          | 4      | 0      | 0      | 0      | 0    |
      | 4       | directus_collections     | 1      | 0      | 0      | 0      | 0    |
      | 4       | directus_fields          | 1      | 0      | 0      | 0      | 0    |
      | 4       | directus_permissions     | 3      | 0      | 0      | 0      | 0    |
      | 4       | directus_policies        | 1      | 0      | 0      | 0      | 0    |
      | 4       | directus_relations       | 1      | 0      | 0      | 0      | 0    |
      | 4       | directus_roles           | 1      | 0      | 0      | 0      | 0    |
      | 4       | directus_users           | 1      | 0      | 0      | 0      | 0    |
      | 4       | geometry_columns         | 0      | 0      | 0      | 0      | 1    |
      | 4       | information_schema       | 1      | 0      | 0      | 0      | 0    |
      | 4       | pg_constraint            | 1      | 0      | 0      | 0      | 0    |
      | 4       | pg_index                 | 2      | 0      | 0      | 0      | 0    |
      | 4       | pg_proc                  | 1      | 0      | 0      | 0      | 0    |

  Scenario: an invited user set active keeps their role and the cached read
    Given the rows of directus_roles:
      | id             | name          |
      | <invitee-role> | invitee-<run> |
    And the rows of directus_users:
      | id        | role           | status  |
      | <invitee> | <invitee-role> | invited |
    And the rows of directus_user_emails:
      | id              | user      | address                   |
      | <invitee-email> | <invitee> | invitee-<run>@example.com |
    And the rows of cache_user_activate_notes:
      | label |
      | v1    |
    And this read is cached:
      | request                                | response              |
      | method: GET                            | code: 200             |+
      | path: /items/cache_user_activate_notes | headers:              |
      | query:                                 |   x-cache-status: HIT |
      |   fields: label                        |                       |
    Then these requests get these responses:
      | request                                | response                         |
      | method: PATCH                          | code: 200                        |+
      | path: /users/<invitee>                 | headers:                         |
      | payload:                               |   x-scoped-cache-purged-tags: >- |
      |   status: active                       |     directus_users,              |
      |                                        |     directus_users:id=<invitee>  |
      | method: GET                            | code: 200                        |+
      | path: /users/<invitee>                 | body:                            |
      | query:                                 |   data:                          |
      |   fields: status,role                  |     status: active               |
      |                                        |     role: <invitee-role>         |
      | method: GET                            | code: 200                        |+
      | path: /items/cache_user_activate_notes | headers:                         |
      | query:                                 |   x-cache-status: HIT            |
      |   fields: label                        |                                  |
    And on postgres the requests ran these statements:
      | request | table                    | select | insert | update | delete |
      | 1       | directus_access          | 2      | 0      | 0      | 0      |
      | 1       | directus_activity        | 0      | 1      | 0      | 0      |
      | 1       | directus_revisions       | 0      | 1      | 0      | 0      |
      | 1       | directus_user_emails     | 2      | 0      | 0      | 0      |
      | 1       | directus_user_identities | 2      | 0      | 0      | 0      |
      | 1       | directus_users           | 3      | 0      | 1      | 0      |
      | 2       | directus_permissions     | 1      | 0      | 0      | 0      |
      | 2       | directus_users           | 2      | 0      | 0      | 0      |
      | 3       | directus_users           | 1      | 0      | 0      | 0      |

  Scenario: a deleted inviter keeps the cached read
    Given the rows of directus_roles:
      | id             | name          |
      | <inviter-role> | inviter-<run> |
      | <invitee-role> | invitee-<run> |
    And the rows of directus_users:
      | id        | role           | status  |
      | <inviter> | <inviter-role> | active  |
      | <invitee> | <invitee-role> | invited |
    And the rows of directus_user_emails:
      | id              | user      | address                   |
      | <inviter-email> | <inviter> | inviter-<run>@example.com |
      | <invitee-email> | <invitee> | invitee-<run>@example.com |
    And the rows of cache_user_delete_notes:
      | label |
      | v1    |
    And this read is cached:
      | request                              | response              |
      | method: GET                          | code: 200             |+
      | path: /items/cache_user_delete_notes | headers:              |
      | query:                               |   x-cache-status: HIT |
      |   fields: label                      |                       |
    Then these requests get these responses:
      | request                              | response                         |
      | method: DELETE                       | code: 204                        |+
      | path: /users/<inviter>               | headers:                         |
      |                                      |   x-scoped-cache-purged-tags:    |
      |                                      |     "directus_users,             |
      |                                      |     directus_users:id=<inviter>, |
      |                                      |     directus_user_emails,        |
      |                                      |     directus_user_emails:id=\    |
      |                                      |     <inviter-email>"             |
      | method: GET                          | code: 200                        |+
      | path: /items/cache_user_delete_notes | headers:                         |
      | query:                               |   x-cache-status: HIT            |
      |   fields: label                      |                                  |
    And on postgres the requests ran these statements:
      | request | table                    | select | insert | update | delete |
      | 1       | directus_access          | 2      | 0      | 0      | 0      |
      | 1       | directus_activity        | 0      | 1      | 0      | 0      |
      | 1       | directus_comments        | 2      | 0      | 0      | 0      |
      | 1       | directus_dashboards      | 1      | 0      | 0      | 0      |
      | 1       | directus_flows           | 1      | 0      | 0      | 0      |
      | 1       | directus_notifications   | 2      | 0      | 0      | 0      |
      | 1       | directus_operations      | 1      | 0      | 0      | 0      |
      | 1       | directus_panels          | 1      | 0      | 0      | 0      |
      | 1       | directus_presets         | 1      | 0      | 0      | 0      |
      | 1       | directus_roles           | 1      | 0      | 0      | 0      |
      | 1       | directus_sessions        | 1      | 0      | 0      | 1      |
      | 1       | directus_shares          | 1      | 0      | 0      | 0      |
      | 1       | directus_user_emails     | 1      | 0      | 0      | 0      |
      | 1       | directus_user_identities | 3      | 0      | 0      | 0      |
      | 1       | directus_users           | 3      | 0      | 0      | 1      |
      | 1       | directus_versions        | 2      | 0      | 0      | 0      |

  Scenario: an invitation accepted with its token drops the cached read
    Given the rows of directus_roles:
      | id             | name          |
      | <invitee-role> | invitee-<run> |
    And the rows of directus_users:
      | id        | role           | status  |
      | <invitee> | <invitee-role> | invited |
    And the rows of directus_user_emails:
      | id      | user      | address                  |
      | <email> | <invitee> | accept-<run>@example.com |
    And the rows of cache_user_accept_notes:
      | label |
      | v1    |
    And this read is cached:
      | request                              | response              |
      | method: GET                          | code: 200             |+
      | path: /items/cache_user_accept_notes | headers:              |
      | query:                               |   x-cache-status: HIT |
      |   fields: label                      |                       |
    Then these requests get these responses:
      | request                              | response                           |
      | method: POST                         | code: 204                          |+
      | path: /users/invite/accept           | headers:                           |
      | payload:                             |   x-scoped-cache-purged-tags: null |
      |   token: !jwt                        |                                    |
      |     email: accept-<run>@example.com  |                                    |
      |     scope: invite                    |                                    |
      |   password: accepted-password        |                                    |
      | method: GET                          | code: 200                          |+
      | path: /items/cache_user_accept_notes | headers:                           |
      | query:                               |   x-cache-status: MISS             |
      |   fields: label                      |                                    |
    And on postgres the requests ran these statements:
      | request | table                    | select | insert | update | delete |
      | 1       | directus_sessions        | 0      | 0      | 0      | 1      |
      | 1       | directus_settings        | 1      | 0      | 0      | 0      |
      | 1       | directus_user_emails     | 3      | 0      | 0      | 0      |
      | 1       | directus_user_identities | 2      | 1      | 0      | 0      |
      | 1       | directus_users           | 2      | 0      | 1      | 0      |
      | 2       | cache_user_accept_notes  | 1      | 0      | 0      | 0      |
      | 2       | directus_users           | 1      | 0      | 0      | 0      |

  Scenario: a user invited again into the same role keeps the cached read
    Given the rows of directus_roles:
      | id          | name       |
      | <same-role> | same-<run> |
    And the rows of directus_users:
      | id        | role        | status  |
      | <invitee> | <same-role> | invited |
    And the rows of directus_user_emails:
      | id              | user      | address                |
      | <invitee-email> | <invitee> | same-<run>@example.com |
    And the rows of cache_user_reinvite_notes:
      | label |
      | v1    |
    And this read is cached:
      | request                                | response              |
      | method: GET                            | code: 200             |+
      | path: /items/cache_user_reinvite_notes | headers:              |
      | query:                                 |   x-cache-status: HIT |
      |   fields: label                        |                       |
    Then these requests get these responses:
      | request                                | response                           |
      | method: POST                           | code: 204                          |+
      | path: /users/invite                    | headers:                           |
      | payload:                               |   x-scoped-cache-purged-tags: null |
      |   email: same-<run>@example.com        |                                    |
      |   role: <same-role>                    |                                    |
      | method: GET                            | code: 200                          |+
      | path: /items/cache_user_reinvite_notes | headers:                           |
      | query:                                 |   x-cache-status: HIT              |
      |   fields: label                        |                                    |
    And on postgres the requests ran these statements:
      | request | table                    | select | insert | update | delete |
      | 1       | directus_user_emails     | 1      | 0      | 0      | 0      |
      | 1       | directus_user_identities | 1      | 0      | 0      | 0      |
      | 1       | directus_users           | 2      | 0      | 0      | 0      |
      | 2       | directus_users           | 1      | 0      | 0      | 0      |

  Scenario: a pending invitee invited into a second role drops the cached read
    Given the rows of directus_roles:
      | id            | name         |
      | <first-role>  | first-<run>  |
      | <second-role> | second-<run> |
    And the rows of directus_users:
      | id        | role         | status  |
      | <invitee> | <first-role> | invited |
    And the rows of directus_user_emails:
      | id              | user      | address                  |
      | <invitee-email> | <invitee> | second-<run>@example.com |
    And the rows of cache_user_second_notes:
      | label |
      | v1    |
    And this read is cached:
      | request                              | response              |
      | method: GET                          | code: 200             |+
      | path: /items/cache_user_second_notes | headers:              |
      | query:                               |   x-cache-status: HIT |
      |   fields: label                      |                       |
    Then these requests get these responses:
      | request                              | response                           |
      | method: POST                         | code: 204                          |+
      | path: /users/invite                  | headers:                           |
      | payload:                             |   x-scoped-cache-purged-tags: null |
      |   email: second-<run>@example.com    |                                    |
      |   role: <second-role>                |                                    |
      | method: GET                          | code: 200                          |+
      | path: /users/<invitee>               | body:                              |
      | query:                               |   data:                            |
      |   fields: status,role                |     status: invited                |
      |                                      |     role: <second-role>            |
      | method: GET                          | code: 200                          |+
      | path: /items/cache_user_second_notes | headers:                           |
      | query:                               |   x-cache-status: MISS             |
      |   fields: label                      |                                    |
    And on postgres the requests ran these statements:
      | request | table                    | select | insert | update | delete | with |
      | 1       | directus_access          | 2      | 0      | 0      | 0      | 0    |
      | 1       | directus_activity        | 0      | 1      | 0      | 0      | 0    |
      | 1       | directus_revisions       | 0      | 1      | 0      | 0      | 0    |
      | 1       | directus_roles           | 1      | 0      | 0      | 0      | 0    |
      | 1       | directus_user_emails     | 2      | 0      | 0      | 0      | 0    |
      | 1       | directus_user_identities | 2      | 0      | 0      | 0      | 0    |
      | 1       | directus_users           | 4      | 0      | 1      | 0      | 0    |
      | 2       | directus_access          | 4      | 0      | 0      | 0      | 0    |
      | 2       | directus_collections     | 1      | 0      | 0      | 0      | 0    |
      | 2       | directus_fields          | 1      | 0      | 0      | 0      | 0    |
      | 2       | directus_permissions     | 1      | 0      | 0      | 0      | 0    |
      | 2       | directus_policies        | 1      | 0      | 0      | 0      | 0    |
      | 2       | directus_relations       | 1      | 0      | 0      | 0      | 0    |
      | 2       | directus_roles           | 1      | 0      | 0      | 0      | 0    |
      | 2       | directus_users           | 2      | 0      | 0      | 0      | 0    |
      | 2       | geometry_columns         | 0      | 0      | 0      | 0      | 1    |
      | 2       | information_schema       | 1      | 0      | 0      | 0      | 0    |
      | 2       | pg_constraint            | 1      | 0      | 0      | 0      | 0    |
      | 2       | pg_index                 | 2      | 0      | 0      | 0      | 0    |
      | 2       | pg_proc                  | 1      | 0      | 0      | 0      | 0    |
      | 3       | cache_user_second_notes  | 1      | 0      | 0      | 0      | 0    |
      | 3       | directus_permissions     | 1      | 0      | 0      | 0      | 0    |
      | 3       | directus_users           | 1      | 0      | 0      | 0      | 0    |

  Scenario: a static token a password reset removed reads no cached answer
    Given the rows of directus_policies:
      | id              | name         | app_access | admin_access |
      | <reader-policy> | reader-<run> | false      | false        |
    And the rows of directus_permissions:
      | policy          | collection             | action | fields |
      | <reader-policy> | cache_user_reset_notes | read   | *      |
    And the rows of directus_users:
      | id      | token       |
      | <squat> | squat-<run> |
    And the rows of directus_access:
      | id             | user    | policy          |
      | <squat-access> | <squat> | <reader-policy> |
    And the rows of directus_user_emails:
      | id            | user    | address                 | contact |
      | <squat-email> | <squat> | squat-<run>@example.com | true    |
    And the rows of cache_user_reset_notes:
      | label |
      | v1    |
    And this read is cached:
      | request                             | response              |
      | as: squat-<run>                     | code: 200             |+
      | method: GET                         | headers:              |
      | path: /items/cache_user_reset_notes |   x-cache-status: HIT |
      | query:                              | body:                 |
      |   fields: label                     |   data:               |
      |                                     |     - label: v1       |
    Then these requests get these responses:
      | request                             | response                                 |
      | method: POST                        | code: 204                                |+
      | path: /auth/password/reset          |                                          |
      | payload:                            |                                          |
      |   token: !jwt                       |                                          |
      |     email: squat-<run>@example.com  |                                          |
      |     scope: password-reset           |                                          |
      |     hash: 33c587                    |                                          |
      |   password: reset-password          |                                          |
      | as: squat-<run>                     | code: 401                                |+
      | method: GET                         | body:                                    |
      | path: /items/cache_user_reset_notes |   errors:                                |
      | query:                              |     - message: Invalid user credentials. |
      |   fields: label                     |                                          |

  Scenario: a rule on a user's field takes its new value after a clear
    Given these requests are sent:
      | request                                 | response  |
      | method: POST                            | code: 200 |+
      | path: /collections                      |           |
      | payload:                                |           |
      |   collection: cache_user_city_notes     |           |
      |   schema: {}                            |           |
      |   meta: {}                              |           |
      |   fields:                               |           |
      |     - field: label                      |           |
      |       type: string                      |           |
      |       meta: {}                          |           |
      |     - field: city                       |           |
      |       type: string                      |           |
      |       meta: {}                          |           |
      | method: POST                            | code: 200 |+
      | path: /items/cache_user_city_notes      |           |
      | payload:                                |           |
      |   - label: in Paris                     |           |
      |     city: paris-<run>                   |           |
      |   - label: in Rome                      |           |
      |     city: rome-<run>                    |           |
      | method: POST                            | code: 200 |+
      | path: /policies                         |           |
      | payload:                                |           |
      |   id: <city-policy>                     |           |
      |   name: city-<run>                      |           |
      |   app_access: false                     |           |
      |   admin_access: false                   |           |
      |   permissions:                          |           |
      |     - collection: cache_user_city_notes |           |
      |       action: read                      |           |
      |       fields: ['*']                     |           |
      |       permissions:                      |           |
      |         city:                           |           |
      |           _eq: $CURRENT_USER.location   |           |
      | method: POST                            | code: 200 |+
      | path: /users                            |           |
      | payload:                                |           |
      |   id: <ada>                             |           |
      |   token: ada-<run>                      |           |
      |   emails:                               |           |
      |     - address: ada-<run>@example.com    |           |
      |   location: paris-<run>                 |           |
      |   policies:                             |           |
      |     - policy: <city-policy>             |           |
      | method: POST                            | code: 200 |+
      | path: /users                            |           |
      | payload:                                |           |
      |   id: <bob>                             |           |
      |   token: bob-<run>                      |           |
      |   emails:                               |           |
      |     - address: bob-<run>@example.com    |           |
      |   location: rome-<run>                  |           |
      |   policies:                             |           |
      |     - policy: <city-policy>             |           |
    Then these requests get these responses:
      | request                            | response                |
      | as: ada-<run>                      | code: 200               |+
      | method: GET                        | headers:                |
      | path: /items/cache_user_city_notes |   x-cache-status: MISS  |
      | query:                             | body:                   |
      |   fields: label                    |   data:                 |
      |                                    |     - label: in Paris   |
      | as: bob-<run>                      | code: 200               |+
      | method: GET                        | headers:                |
      | path: /items/cache_user_city_notes |   x-cache-status: MISS  |
      | query:                             | body:                   |
      |   fields: label                    |   data:                 |
      |                                    |     - label: in Rome    |
      | as: ada-<run>                      | code: 200               |+
      | method: GET                        | headers:                |
      | path: /items/cache_user_city_notes |   x-cache-status: MISS  |
      | query:                             | body:                   |
      |   fields: label,city               |   data:                 |
      |                                    |     - label: in Paris   |
      |                                    |       city: paris-<run> |
      | as: ada-<run>                      | code: 200               |+
      | method: GET                        | headers:                |
      | path: /items/cache_user_city_notes |   x-cache-status: HIT   |
      | query:                             | body:                   |
      |   fields: label                    |   data:                 |
      |                                    |     - label: in Paris   |
      | method: PATCH                      | code: 200               |+
      | path: /users/<ada>                 |                         |
      | payload:                           |                         |
      |   location: rome-<run>             |                         |
      | method: POST                       | code: 200               |+
      | path: /utils/cache/clear           |                         |
      | as: ada-<run>                      | code: 200               |+
      | method: GET                        | headers:                |
      | path: /items/cache_user_city_notes |   x-cache-status: MISS  |
      | query:                             | body:                   |
      |   fields: label,city               |   data:                 |
      |                                    |     - label: in Rome    |
      |                                    |       city: rome-<run>  |

  Scenario: a cached users search is read again once an address leaves it
    Given the rows of directus_users:
      | id    | status |
      | <ada> | active |
    And the rows of directus_user_emails:
      | id     | user  | address               | contact |
      | <home> | <ada> | ada-<run>@example.com | true    |
      | <work> | <ada> | eve-<run>@example.com | false   |
    And this read is cached:
      | request             | response              |
      | method: GET         | code: 200             |+
      | path: /users        | headers:              |
      | query:              |   x-cache-status: HIT |
      |   search: eve-<run> | body:                 |
      |   fields: id        |   data:               |
      |                     |     - id: <ada>       |
      | method: GET         | code: 200             |+
      | path: /users        | headers:              |
      | query:              |   x-cache-status: HIT |
      |   search: eve-<run> | body:                 |
      |   fields: id        |   data:               |
      |   filter:           |     - id: <ada>       |
      |     status:         |                       |
      |       _eq: active   |                       |
    Then these requests get these responses:
      | request             | response               |
      | method: PATCH       | code: 200              |+
      | path: /users/<ada>  |                        |
      | payload:            |                        |
      |   emails:           |                        |
      |     delete:         |                        |
      |       - <work>      |                        |
      | method: GET         | code: 200              |+
      | path: /users        | headers:               |
      | query:              |   x-cache-status: MISS |
      |   search: eve-<run> | body:                  |
      |   fields: id        |   data: []             |
      | method: GET         | code: 200              |+
      | path: /users        | headers:               |
      | query:              |   x-cache-status: MISS |
      |   search: eve-<run> | body:                  |
      |   fields: id        |   data: []             |
      |   filter:           |                        |
      |     status:         |                        |
      |       _eq: active   |                        |
