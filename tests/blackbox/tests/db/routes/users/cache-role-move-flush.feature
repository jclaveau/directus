Feature: A user moved to another role through the role drops the cached reads

  - The feature runs against an instance of its own with the response cache
    on, in memory, and `CACHE_AUTO_PURGE` off: only a write that changes
    rights, such as a user's role, flushes it.
  - `PATCH /roles/:id` with a `users` list writes each user through an upsert
    of the batch, which runs its rows with the purge deferred to it.
  - A request authenticates as the admin, unless it names the token it sends
    `as`. `<run>` stands for a value unique to the scenario, and any other
    `<name>` for a uuid of its own. A response cell states the keys it checks.

  Scenario: a user moved to a role that cannot read loses the cached read
    Given these requests are sent:
      | request                                 | response  |
      | method: POST                            | code: 200 |+
      | path: /collections                      |           |
      | payload:                                |           |
      |   collection: cache_role_move_notes     |           |
      |   schema: {}                            |           |
      |   meta: {}                              |           |
      |   fields:                               |           |
      |     - field: label                      |           |
      |       type: string                      |           |
      |       meta: {}                          |           |
      | method: POST                            | code: 200 |+
      | path: /items/cache_role_move_notes      |           |
      | payload:                                |           |
      |   label: v1                             |           |
      | method: POST                            | code: 200 |+
      | path: /policies                         |           |
      | payload:                                |           |
      |   id: <reader-policy>                   |           |
      |   name: reader-<run>                    |           |
      |   app_access: false                     |           |
      |   admin_access: false                   |           |
      |   permissions:                          |           |
      |     - collection: cache_role_move_notes |           |
      |       action: read                      |           |
      |       fields: ['*']                     |           |
      | method: POST                            | code: 200 |+
      | path: /roles                            |           |
      | payload:                                |           |
      |   id: <reader-role>                     |           |
      |   name: reader-<run>                    |           |
      |   policies:                             |           |
      |     - policy: <reader-policy>           |           |
      | method: POST                            | code: 200 |+
      | path: /roles                            |           |
      | payload:                                |           |
      |   id: <outsider-role>                   |           |
      |   name: outsider-<run>                  |           |
      | method: POST                            | code: 200 |+
      | path: /users                            |           |
      | payload:                                |           |
      |   id: <mover>                           |           |
      |   password: user-password               |           |
      |   emails:                               |           |
      |     - address: mover-<run>@example.com  |           |
      |   role: <reader-role>                   |           |
      |   token: mover-<run>                    |           |
    Then these requests get these responses:
      | request                            | response                        |
      | as: mover-<run>                    | code: 200                       |+
      | method: GET                        | headers:                        |
      | path: /items/cache_role_move_notes |   x-cache-status: MISS          |
      | query:                             | body:                           |
      |   fields: label                    |   data:                         |
      |                                    |     - label: v1                 |
      | as: mover-<run>                    | code: 200                       |+
      | method: GET                        | headers:                        |
      | path: /items/cache_role_move_notes |   x-cache-status: HIT           |
      | query:                             | body:                           |
      |   fields: label                    |   data:                         |
      |                                    |     - label: v1                 |
      | method: PATCH                      | code: 200                       |+
      | path: /roles/<outsider-role>       |                                 |
      | payload:                           |                                 |
      |   users:                           |                                 |
      |     - id: <mover>                  |                                 |
      | as: mover-<run>                    | code: 403                       |+
      | method: GET                        | body:                           |
      | path: /items/cache_role_move_notes |   errors:                       |
      | query:                             |     - message: >-               |
      |   fields: label                    |         You don't have          |
      |                                    |         permission to access    |
      |                                    |         collection              |
      |                                    |         "cache_role_move_notes" |
      |                                    |         or it does not exist.   |
      |                                    |         Queried in root.        |
    And on postgres the requests ran these statements:
      | request | table                    | select | insert | update | delete |
      | 3       | directus_access          | 4      | 0      | 0      | 0      |
      | 3       | directus_activity        | 0      | 2      | 0      | 0      |
      | 3       | directus_revisions       | 0      | 1      | 0      | 0      |
      | 3       | directus_roles           | 6      | 0      | 0      | 0      |
      | 3       | directus_user_emails     | 1      | 0      | 0      | 0      |
      | 3       | directus_user_identities | 1      | 0      | 0      | 0      |
      | 3       | directus_users           | 8      | 0      | 1      | 0      |

  Scenario: a rule on a user's field takes its new value after a clear
    Given these requests are sent:
      | request                                  | response  |
      | method: POST                             | code: 200 |+
      | path: /collections                       |           |
      | payload:                                 |           |
      |   collection: cache_role_move_cities     |           |
      |   schema: {}                             |           |
      |   meta: {}                               |           |
      |   fields:                                |           |
      |     - field: label                       |           |
      |       type: string                       |           |
      |       meta: {}                           |           |
      |     - field: city                        |           |
      |       type: string                       |           |
      |       meta: {}                           |           |
      | method: POST                             | code: 200 |+
      | path: /items/cache_role_move_cities      |           |
      | payload:                                 |           |
      |   - label: in Paris                      |           |
      |     city: paris-<run>                    |           |
      |   - label: in Rome                       |           |
      |     city: rome-<run>                     |           |
      | method: POST                             | code: 200 |+
      | path: /policies                          |           |
      | payload:                                 |           |
      |   id: <city-policy>                      |           |
      |   name: city-<run>                       |           |
      |   app_access: false                      |           |
      |   admin_access: false                    |           |
      |   permissions:                           |           |
      |     - collection: cache_role_move_cities |           |
      |       action: read                       |           |
      |       fields: ['*']                      |           |
      |       permissions:                       |           |
      |         city:                            |           |
      |           _eq: $CURRENT_USER.location    |           |
      | method: POST                             | code: 200 |+
      | path: /users                             |           |
      | payload:                                 |           |
      |   id: <ada>                              |           |
      |   token: ada-<run>                       |           |
      |   emails:                                |           |
      |     - address: ada-<run>@example.com     |           |
      |   location: paris-<run>                  |           |
      |   policies:                              |           |
      |     - policy: <city-policy>              |           |
      | method: POST                             | code: 200 |+
      | path: /users                             |           |
      | payload:                                 |           |
      |   id: <bob>                              |           |
      |   token: bob-<run>                       |           |
      |   emails:                                |           |
      |     - address: bob-<run>@example.com     |           |
      |   location: rome-<run>                   |           |
      |   policies:                              |           |
      |     - policy: <city-policy>              |           |
    Then these requests get these responses:
      | request                             | response                |
      | as: ada-<run>                       | code: 200               |+
      | method: GET                         | headers:                |
      | path: /items/cache_role_move_cities |   x-cache-status: MISS  |
      | query:                              | body:                   |
      |   fields: label                     |   data:                 |
      |                                     |     - label: in Paris   |
      | as: bob-<run>                       | code: 200               |+
      | method: GET                         | headers:                |
      | path: /items/cache_role_move_cities |   x-cache-status: MISS  |
      | query:                              | body:                   |
      |   fields: label                     |   data:                 |
      |                                     |     - label: in Rome    |
      | as: ada-<run>                       | code: 200               |+
      | method: GET                         | headers:                |
      | path: /items/cache_role_move_cities |   x-cache-status: MISS  |
      | query:                              | body:                   |
      |   fields: label,city                |   data:                 |
      |                                     |     - label: in Paris   |
      |                                     |       city: paris-<run> |
      | as: ada-<run>                       | code: 200               |+
      | method: GET                         | headers:                |
      | path: /items/cache_role_move_cities |   x-cache-status: HIT   |
      | query:                              | body:                   |
      |   fields: label                     |   data:                 |
      |                                     |     - label: in Paris   |
      | method: PATCH                       | code: 200               |+
      | path: /users/<ada>                  |                         |
      | payload:                            |                         |
      |   location: rome-<run>              |                         |
      | method: POST                        | code: 200               |+
      | path: /utils/cache/clear            |                         |
      | as: ada-<run>                       | code: 200               |+
      | method: GET                         | headers:                |
      | path: /items/cache_role_move_cities |   x-cache-status: MISS  |
      | query:                              | body:                   |
      |   fields: label,city                |   data:                 |
      |                                     |     - label: in Rome    |
      |                                     |       city: rome-<run>  |
