Feature: A stored value holding a malformed function call is refused as a 400

  - A request authenticates as the admin, or with the token its `as` cell
    holds. `<reader-token>` stands for a uuid of its own. A response cell
    states the keys it checks.
  - A stored filter (a field validation, a permission) is parsed on every
    request that reads it: a $NOW adjustment it cannot read names the stored
    value in a 400, as the same $NOW in a request filter does (#803).
  - A refusal thrown before any DDL is a Directus error, never a driver one:
    its message is not read for a pool phrase (#803).

  Scenario: a field validation holding an unreadable $NOW refuses the write
    Given these requests are sent:
      | request                                   | response  |
      | method: POST                              | code: 200 |+
      | path: /collections                        |           |
      | payload:                                  |           |
      |   collection: test_mfr_validation         |           |
      |   schema: {}                              |           |
      |   meta: {}                                |           |
      |   fields:                                 |           |
      |     - field: id                           |           |
      |       type: integer                       |           |
      |       schema:                             |           |
      |         is_primary_key: true              |           |
      |         has_auto_increment: true          |           |
      |     - field: due_on                       |           |
      |       type: date                          |           |
      |       schema: {}                          |           |
      |       meta:                               |           |
      |         validation:                       |           |
      |           due_on:                         |           |
      |             _gte: $NOW(-1 dya)            |           |
    Then these requests get these responses:
      | request                          | response                              |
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
      | request                                   | response  |
      | method: POST                              | code: 200 |+
      | path: /collections                        |           |
      | payload:                                  |           |
      |   collection: test_mfr_permission         |           |
      |   schema: {}                              |           |
      |   meta: {}                                |           |
      |   fields:                                 |           |
      |     - field: id                           |           |
      |       type: integer                       |           |
      |       schema:                             |           |
      |         is_primary_key: true              |           |
      |         has_auto_increment: true          |           |
      |     - field: due_on                       |           |
      |       type: date                          |           |
      |       schema: {}                          |           |
      |       meta: {}                            |           |
    And a user whose token is <reader-token> may read:
      | collection          | fields    | permissions                        |
      | test_mfr_permission | id,due_on | {due_on: {_gte: $NOW(-1 dya)}}     |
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
      | request                                   | response  |
      | method: POST                              | code: 200 |+
      | path: /collections                        |           |
      | payload:                                  |           |
      |   collection: test_mfr_default            |           |
      |   schema: {}                              |           |
      |   meta: {}                                |           |
      |   fields:                                 |           |
      |     - field: id                           |           |
      |       type: integer                       |           |
      |       schema:                             |           |
      |         is_primary_key: true              |           |
      |         has_auto_increment: true          |           |
      |     - field: due_on                       |           |
      |       type: timestamp                     |           |
      |       schema: {}                          |           |
      |       meta: {}                            |           |
    Then these requests get these responses:
      | request                               | response                             |
      | method: PATCH                         | code: 400                            |+
      | path: /fields/test_mfr_default/due_on | body:                                |
      | payload:                              |   errors:                            |
      |   schema:                             |     - message: >-                    |
      |     default_value: >-                 |         Invalid payload. Default     |
      |       CURRENT_TIMESTAMP((pool is      |         "CURRENT_TIMESTAMP((pool is  |
      |       probably full)                  |         probably full)" holds no     |
      |                                       |         precision.                   |
      |                                       |       extensions:                    |
      |                                       |         code: INVALID_PAYLOAD        |
