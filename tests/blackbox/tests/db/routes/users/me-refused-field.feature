Feature: /users/me refuses a field its user may not read

  - /users/me answered 200 with the id alone when one asked field was refused,
    every other field dropped unsaid: an app reading its user's profile took
    the account for one without it. It now answers the 403 /users/<id> does.
  - A user who may read nothing of directus_users still learns their id, by
    `fields=id` or a bare `*`.
  - A request authenticates with the token its `as` cell holds. `<run>` stands
    for a value unique to the scenario, and any other `<name>` for a uuid of its
    own. A response cell states the keys it checks.

  Scenario: a refused field answers 403 naming it
    Given the rows of directus_policies:
      | id              | name         | app_access | admin_access |
      | <reader-policy> | reader-<run> | false      | false        |
    And the rows of directus_permissions:
      | policy          | collection     | action | fields        |
      | <reader-policy> | directus_users | read   | id,first_name |
    And the rows of directus_users:
      | id       | first_name | token          |
      | <reader> | Ana        | <reader-token> |
    And the rows of directus_access:
      | id              | user     | policy          |
      | <reader-access> | <reader> | <reader-policy> |
    Then these requests get these responses:
      | request              | response                                    |
      | as: <reader-token>   | code: 200                                   |+
      | method: GET          | body:                                       |
      | path: /users/me      |   data:                                     |
      | query:               |     id: <reader>                            |
      |   fields:            |     first_name: Ana                         |
      |     - id             |                                             |
      |     - first_name     |                                             |
      | as: <reader-token>   | code: 403                                   |+
      | method: GET          | body:                                       |
      | path: /users/me      |   errors:                                   |
      | query:               |     - message: >-                           |
      |   fields:            |         You don't have permission to access |
      |     - id             |         field "tfa_secret" in collection    |
      |     - first_name     |         "directus_users" or it does not     |
      |     - tfa_secret     |         exist. Queried in root.             |
      |                      |       extensions:                           |
      |                      |         code: FORBIDDEN                     |

  Scenario: a user who may read nothing of directus_users learns their id
    Given the rows of directus_users:
      | id       | first_name | token          |
      | <reader> | Ana        | <reader-token> |
    Then these requests get these responses:
      | request            | response         |
      | as: <reader-token> | code: 200        |+
      | method: GET        | body:            |
      | path: /users/me    |   data:          |
      | query:             |     id: <reader> |
      |   fields:          |                  |
      |     - id           |                  |
      | as: <reader-token> | code: 200        |+
      | method: GET        | body:            |
      | path: /users/me    |   data:          |
      |                    |     id: <reader> |
