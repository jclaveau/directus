Feature: A stored value holding a malformed function call is refused as a 400

  - A request authenticates as the admin, or with the token its `as` cell
    holds. `<reader-token>` stands for a uuid of its own. A response cell
    states the keys it checks.
  - A stored filter (a field validation, a permission) is parsed on every
    request that reads it: a $NOW adjustment it cannot read names the stored
    value in a 400, as the same $NOW in a request filter does (#803).
  - Saving such a filter is refused (#813), so a stored one is seeded as rows.
  - A refusal thrown before any DDL is a Directus error, never a driver one:
    its message is not read for a pool phrase (#803).

  Scenario: a field validation holding an unreadable $NOW refuses the write
    Given these requests are sent:
      | request                           | response  |
      | method: POST                      | code: 200 |+
      | path: /collections                |           |
      | payload:                          |           |
      |   collection: test_mfr_validation |           |
      |   schema: {}                      |           |
      |   meta: {}                        |           |
      |   fields:                         |           |
      |     - field: id                   |           |
      |       type: integer               |           |
      |       schema:                     |           |
      |         is_primary_key: true      |           |
      |         has_auto_increment: true  |           |
      |     - field: due_on               |           |
      |       type: date                  |           |
      |       schema: {}                  |           |
    And the rows of directus_fields:
      | collection          | field  | validation                         |
      | test_mfr_validation | due_on | {"due_on":{"_gte":"$NOW(-1 dya)"}} |
    Then these requests get these responses:
      | request                          | response                              |
      | method: POST                     | code: 200                             |+
      | path: /utils/cache/clear?system  |                                       |
      | method: POST                     | code: 400                             |+
      | path: /items/test_mfr_validation | body:                                 |
      | payload:                         |   errors:                             |
      |   due_on: '2026-12-17'           |     - message: >-                     |
      |                                  |         Invalid query. "$NOW(-1 dya)" |
      |                                  |         holds no date adjustment.     |
      |                                  |       extensions:                     |
      |                                  |         code: INVALID_QUERY           |

  Scenario: a read permission holding an unreadable $NOW refuses the read
    Given these requests are sent:
      | request                           | response  |
      | method: POST                      | code: 200 |+
      | path: /collections                |           |
      | payload:                          |           |
      |   collection: test_mfr_permission |           |
      |   schema: {}                      |           |
      |   meta: {}                        |           |
      |   fields:                         |           |
      |     - field: id                   |           |
      |       type: integer               |           |
      |       schema:                     |           |
      |         is_primary_key: true      |           |
      |         has_auto_increment: true  |           |
      |     - field: due_on               |           |
      |       type: date                  |           |
      |       schema: {}                  |           |
      |       meta: {}                    |           |
    And the rows of directus_policies:
      | id       | name         | app_access | admin_access |
      | <reader> | reader-<run> | false      | false        |
    And the rows of directus_permissions:
      | policy   | collection          | action | fields    | permissions        |
      | <reader> | test_mfr_permission | read   | id,due_on | {"due_on":         |+
      |          |                     |        |           |   {"_gte":         |
      |          |                     |        |           |   "$NOW(-1 dya)"}} |
    And the rows of directus_users:
      | id            | email                    | token          |
      | <reader-user> | reader-<run>@example.com | <reader-token> |
    And the rows of directus_access:
      | id              | user          | policy   |
      | <reader-access> | <reader-user> | <reader> |
    Then these requests get these responses:
      | request                          | response                              |
      | as: <reader-token>               | code: 400                             |+
      | method: GET                      | body:                                 |
      | path: /items/test_mfr_permission |   errors:                             |
      |                                  |     - message: >-                     |
      |                                  |         Invalid query. "$NOW(-1 dya)" |
      |                                  |         holds no date adjustment.     |
      |                                  |       extensions:                     |
      |                                  |         code: INVALID_QUERY           |

  Scenario: a timestamp default echoing a pool phrase is refused as a payload
    Given these requests are sent:
      | request                          | response  |
      | method: POST                     | code: 200 |+
      | path: /collections               |           |
      | payload:                         |           |
      |   collection: test_mfr_default   |           |
      |   schema: {}                     |           |
      |   meta: {}                       |           |
      |   fields:                        |           |
      |     - field: id                  |           |
      |       type: integer              |           |
      |       schema:                    |           |
      |         is_primary_key: true     |           |
      |         has_auto_increment: true |           |
      |     - field: due_on              |           |
      |       type: timestamp            |           |
      |       schema: {}                 |           |
      |       meta: {}                   |           |
    Then these requests get these responses:
      | request                               | response                            |
      | method: PATCH                         | code: 400                           |+
      | path: /fields/test_mfr_default/due_on | body:                               |
      | payload:                              |   errors:                           |
      |   schema:                             |     - message: >-                   |
      |     default_value: >-                 |         Invalid payload. Default    |
      |       CURRENT_TIMESTAMP((pool is      |         "CURRENT_TIMESTAMP((pool is |
      |       probably full)                  |         probably full)" holds no    |
      |                                       |         precision.                  |
      |                                       |       extensions:                   |
      |                                       |         code: INVALID_PAYLOAD       |

  Scenario: a permission holding an unreadable $NOW is refused on save
    Given the rows of directus_policies:
      | id      | name        | app_access | admin_access |
      | <saver> | saver-<run> | false      | false        |
    Then these requests get these responses:
      | request                              | response                        |
      | method: POST                         | code: 400                       |+
      | path: /permissions                   | body:                           |
      | payload:                             |   errors:                       |
      |   policy: <saver>                    |     - message: >-               |
      |   collection: directus_folders       |         Invalid payload.        |
      |   action: read                       |         "$NOW(-1 dya)" holds no |
      |   fields: ['*']                      |         date adjustment.        |
      |   permissions:                       |       extensions:               |
      |     name:                            |         code: INVALID_PAYLOAD   |
      |       _gte: $NOW(-1 dya)             |                                 |
      | method: PATCH                        | code: 400                       |+
      | path: /policies/<saver>              | body:                           |
      | payload:                             |   errors:                       |
      |   permissions:                       |     - message: >-               |
      |     create:                          |         Invalid payload.        |
      |       - collection: directus_folders |         "$NOW(-1 dya)" holds no |
      |         action: create               |         date adjustment.        |
      |         fields: ['*']                |       extensions:               |
      |         presets:                     |         code: INVALID_PAYLOAD   |
      |           name: $NOW(-1 dya)         |                                 |

  Scenario: a field condition or validation holding an unreadable $NOW is refused on save
    Given these requests are sent:
      | request                          | response  |
      | method: POST                     | code: 200 |+
      | path: /collections               |           |
      | payload:                         |           |
      |   collection: test_mfr_saved     |           |
      |   schema: {}                     |           |
      |   meta: {}                       |           |
      |   fields:                        |           |
      |     - field: id                  |           |
      |       type: integer              |           |
      |       schema:                    |           |
      |         is_primary_key: true     |           |
      |         has_auto_increment: true |           |
      |     - field: due_on              |           |
      |       type: date                 |           |
      |       schema: {}                 |           |
      |       meta: {}                   |           |
    Then these requests get these responses:
      | request                             | response                        |
      | method: PATCH                       | code: 400                       |+
      | path: /fields/test_mfr_saved/due_on | body:                           |
      | payload:                            |   errors:                       |
      |   meta:                             |     - message: >-               |
      |     conditions:                     |         Invalid payload.        |
      |       - name: overdue               |         "$NOW(-1 dya)" holds no |
      |         rule:                       |         date adjustment.        |
      |           due_on:                   |       extensions:               |
      |             _lt: $NOW(-1 dya)       |         code: INVALID_PAYLOAD   |
      |         hidden: true                |                                 |
      | method: POST                        | code: 400                       |+
      | path: /fields/test_mfr_saved        | body:                           |
      | payload:                            |   errors:                       |
      |   field: reason                     |     - message: >-               |
      |   type: string                      |         Invalid payload.        |
      |   meta:                             |         "$NOW(-1 dya)" holds no |
      |     validation:                     |         date adjustment.        |
      |       due_on:                       |       extensions:               |
      |         _gte: $NOW(-1 dya)          |         code: INVALID_PAYLOAD   |
