Feature: A filter, a sort and a count through an o2m read only its readable rows

  - `test_join_rule_article` lists its `test_join_rule_link` rows through the
    o2m field `links`, and a link its `test_join_rule_note` rows through `notes`.
  - The feature runs against an instance of its own with the response cache on, in
    Redis, and `CACHE_AUTO_PURGE` scoped: a read tells by its `x-cache-status` whether
    the write before it dropped its entry.
  - A request authenticates as the admin, or with the token its `as` cell holds.
    `<run>` stands for a value unique to the scenario, and any other `<name>` for a
    uuid of its own. A response cell states the keys it checks.

  Scenario: a filter matches no link the reader cannot read
    Given the rows of directus_policies:
      | id       | name         | app_access | admin_access |
      | <policy> | reader-<run> | false      | false        |
    And the rows of directus_permissions:
      | policy   | collection             | action | fields | permissions               |
      | <policy> | test_join_rule_article | read   | *      | {}                        |
      | <policy> | test_join_rule_link    | read   | *      | {"status":{"_eq":"open"}} |
    And the rows of directus_users:
      | id       | email                    | token        |
      | <reader> | reader-<run>@example.com | reader-<run> |
    And the rows of directus_access:
      | id              | user     | policy   |
      | <reader-access> | <reader> | <policy> |
    And the rows of test_join_rule_article:
      | id      | title |
      | <run>-a | one   |
      | <run>-b | two   |
    And the rows of test_join_rule_link:
      | id       | article | name    | status |
      | <run>-a1 | <run>-a | x-<run> | open   |
      | <run>-b1 | <run>-b | x-<run> | closed |
    And this read is cached:
      | request                             | response              |
      | as: reader-<run>                    | code: 200             |+
      | method: GET                         | headers:              |
      | path: /items/test_join_rule_article |   x-cache-status: HIT |
      | query:                              | body:                 |
      |   fields: id                        |   data:               |
      |   sort: id                          |     - id: <run>-a     |
      |   filter[links][name][_eq]: x-<run> |                       |
    Then these requests get these responses:
      | request                                   | response               |
      | method: GET                               | code: 200              |+
      | path: /items/test_join_rule_article       | body:                  |
      | query:                                    |   data:                |
      |   fields: id                              |     - id: <run>-a      |
      |   sort: id                                |     - id: <run>-b      |
      |   filter[links][name][_eq]: x-<run>       |                        |
      | method: PATCH                             | code: 200              |+
      | path: /items/test_join_rule_link/<run>-b1 |                        |
      | payload:                                  |                        |
      |   status: open                            |                        |
      | as: reader-<run>                          | code: 200              |+
      | method: GET                               | headers:               |
      | path: /items/test_join_rule_article       |   x-cache-status: MISS |
      | query:                                    | body:                  |
      |   fields: id                              |   data:                |
      |   sort: id                                |     - id: <run>-a      |
      |   filter[links][name][_eq]: x-<run>       |     - id: <run>-b      |

  Scenario: a sort reads no link the reader cannot read
    Given the rows of directus_policies:
      | id       | name         | app_access | admin_access |
      | <policy> | reader-<run> | false      | false        |
    And the rows of directus_permissions:
      | policy   | collection             | action | fields | permissions               |
      | <policy> | test_join_rule_article | read   | *      | {}                        |
      | <policy> | test_join_rule_link    | read   | *      | {"status":{"_eq":"open"}} |
    And the rows of directus_users:
      | id       | email                    | token        |
      | <reader> | reader-<run>@example.com | reader-<run> |
    And the rows of directus_access:
      | id              | user     | policy   |
      | <reader-access> | <reader> | <policy> |
    And the rows of test_join_rule_article:
      | id      | title |
      | <run>-a | one   |
      | <run>-b | two   |
    And the rows of test_join_rule_link:
      | id       | article | name | status |
      | <run>-a1 | <run>-a | m    | open   |
      | <run>-b1 | <run>-b | a    | open   |
      | <run>-b2 | <run>-b | z    | closed |
    And this read is cached:
      | request                             | response              |
      | as: reader-<run>                    | code: 200             |+
      | method: GET                         | headers:              |
      | path: /items/test_join_rule_article |   x-cache-status: HIT |
      | query:                              | body:                 |
      |   fields: id                        |   data:               |
      |   sort: -links.name                 |     - id: <run>-a     |
      |   filter[id][_starts_with]: <run>-  |     - id: <run>-b     |
    Then these requests get these responses:
      | request                                   | response               |
      | method: GET                               | code: 200              |+
      | path: /items/test_join_rule_article       | body:                  |
      | query:                                    |   data:                |
      |   fields: id                              |     - id: <run>-b      |
      |   sort: -links.name                       |     - id: <run>-a      |
      |   filter[id][_starts_with]: <run>-        |                        |
      | method: PATCH                             | code: 200              |+
      | path: /items/test_join_rule_link/<run>-b2 |                        |
      | payload:                                  |                        |
      |   status: open                            |                        |
      | as: reader-<run>                          | code: 200              |+
      | method: GET                               | headers:               |
      | path: /items/test_join_rule_article       |   x-cache-status: MISS |
      | query:                                    | body:                  |
      |   fields: id                              |   data:                |
      |   sort: -links.name                       |     - id: <run>-b      |
      |   filter[id][_starts_with]: <run>-        |     - id: <run>-a      |

  Scenario: a count matches no link the reader cannot read
    Given the rows of directus_policies:
      | id       | name         | app_access | admin_access |
      | <policy> | reader-<run> | false      | false        |
    And the rows of directus_permissions:
      | policy   | collection             | action | fields | permissions               |
      | <policy> | test_join_rule_article | read   | *      | {}                        |
      | <policy> | test_join_rule_link    | read   | *      | {"status":{"_eq":"open"}} |
    And the rows of directus_users:
      | id       | email                    | token        |
      | <reader> | reader-<run>@example.com | reader-<run> |
    And the rows of directus_access:
      | id              | user     | policy   |
      | <reader-access> | <reader> | <policy> |
    And the rows of test_join_rule_article:
      | id      | title |
      | <run>-a | one   |
      | <run>-b | two   |
    And the rows of test_join_rule_link:
      | id       | article | name    | status |
      | <run>-a1 | <run>-a | x-<run> | open   |
      | <run>-b1 | <run>-b | x-<run> | closed |
    And this read is cached:
      | request                             | response              |
      | as: reader-<run>                    | code: 200             |+
      | method: GET                         | headers:              |
      | path: /items/test_join_rule_article |   x-cache-status: HIT |
      | query:                              | body:                 |
      |   aggregate[count]: '*'             |   data:               |
      |   filter[links][name][_eq]: x-<run> |     - count: "1"      |
    Then these requests get these responses:
      | request                                   | response               |
      | method: GET                               | code: 200              |+
      | path: /items/test_join_rule_article       | body:                  |
      | query:                                    |   data:                |
      |   aggregate[count]: '*'                   |     - count: "2"       |
      |   filter[links][name][_eq]: x-<run>       |                        |
      | method: PATCH                             | code: 200              |+
      | path: /items/test_join_rule_link/<run>-b1 |                        |
      | payload:                                  |                        |
      |   status: open                            |                        |
      | as: reader-<run>                          | code: 200              |+
      | method: GET                               | headers:               |
      | path: /items/test_join_rule_article       |   x-cache-status: MISS |
      | query:                                    | body:                  |
      |   aggregate[count]: '*'                   |   data:                |
      |   filter[links][name][_eq]: x-<run>       |     - count: "2"       |

  Scenario: a _null matches an article whose links the reader cannot read
    Given the rows of directus_policies:
      | id       | name         | app_access | admin_access |
      | <policy> | reader-<run> | false      | false        |
    And the rows of directus_permissions:
      | policy   | collection             | action | fields | permissions               |
      | <policy> | test_join_rule_article | read   | *      | {}                        |
      | <policy> | test_join_rule_link    | read   | *      | {"status":{"_eq":"open"}} |
    And the rows of directus_users:
      | id       | email                    | token        |
      | <reader> | reader-<run>@example.com | reader-<run> |
    And the rows of directus_access:
      | id              | user     | policy   |
      | <reader-access> | <reader> | <policy> |
    And the rows of test_join_rule_article:
      | id      | title |
      | <run>-a | one   |
      | <run>-b | two   |
      | <run>-c | three |
    And the rows of test_join_rule_link:
      | id       | article | name | status |
      | <run>-a1 | <run>-a | m    | open   |
      | <run>-b1 | <run>-b | m    | closed |
    And this read is cached:
      | request                             | response              |
      | as: reader-<run>                    | code: 200             |+
      | method: GET                         | headers:              |
      | path: /items/test_join_rule_article |   x-cache-status: HIT |
      | query:                              | body:                 |
      |   fields: id                        |   data:               |
      |   sort: id                          |     - id: <run>-b     |
      |   filter[id][_starts_with]: <run>-  |     - id: <run>-c     |
      |   filter[links][id][_null]: true    |                       |
    Then these requests get these responses:
      | request                                   | response               |
      | method: GET                               | code: 200              |+
      | path: /items/test_join_rule_article       | body:                  |
      | query:                                    |   data:                |
      |   fields: id                              |     - id: <run>-c      |
      |   sort: id                                |                        |
      |   filter[id][_starts_with]: <run>-        |                        |
      |   filter[links][id][_null]: true          |                        |
      | method: PATCH                             | code: 200              |+
      | path: /items/test_join_rule_link/<run>-b1 |                        |
      | payload:                                  |                        |
      |   status: open                            |                        |
      | as: reader-<run>                          | code: 200              |+
      | method: GET                               | headers:               |
      | path: /items/test_join_rule_article       |   x-cache-status: MISS |
      | query:                                    | body:                  |
      |   fields: id                              |   data:                |
      |   sort: id                                |     - id: <run>-c      |
      |   filter[id][_starts_with]: <run>-        |                        |
      |   filter[links][id][_null]: true          |                        |

  Scenario: an _or follows an article with no readable link
    Given the rows of directus_policies:
      | id       | name         | app_access | admin_access |
      | <policy> | reader-<run> | false      | false        |
    And the rows of directus_permissions:
      | policy   | collection             | action | fields | permissions               |
      | <policy> | test_join_rule_article | read   | *      | {}                        |
      | <policy> | test_join_rule_link    | read   | *      | {"status":{"_eq":"open"}} |
    And the rows of directus_users:
      | id       | email                    | token        |
      | <reader> | reader-<run>@example.com | reader-<run> |
    And the rows of directus_access:
      | id              | user     | policy   |
      | <reader-access> | <reader> | <policy> |
    And the rows of test_join_rule_article:
      | id      | title   |
      | <run>-a | t-<run> |
      | <run>-b | two     |
    And the rows of test_join_rule_link:
      | id       | article | name    | status |
      | <run>-b1 | <run>-b | x-<run> | closed |
    And this read is cached:
      | request                                    | response              |
      | as: reader-<run>                           | code: 200             |+
      | method: GET                                | headers:              |
      | path: /items/test_join_rule_article        |   x-cache-status: HIT |
      | query:                                     | body:                 |
      |   fields: id                               |   data:               |
      |   sort: id                                 |     - id: <run>-a     |
      |   filter: >-                               |                       |
      |     {"_or":[                               |                       |
      |     {"title":{"_eq":"t-<run>"}},           |                       |
      |     {"links":{"name":{"_eq":"x-<run>"}}}]} |                       |
    Then these requests get these responses:
      | request                                     | response               |
      | method: GET                                 | code: 200              |+
      | path: /items/test_join_rule_article         | body:                  |
      | query:                                      |   data:                |
      |   fields: id                                |     - id: <run>-a      |
      |   sort: id                                  |     - id: <run>-b      |
      |   filter: >-                                |                        |
      |     {"_or":[                                |                        |
      |     {"title":{"_eq":"t-<run>"}},            |                        |
      |     {"links":{"name":{"_eq":"x-<run>"}}}]}  |                        |
      | method: PATCH                               | code: 200              |+
      | path: /items/test_join_rule_article/<run>-b |                        |
      | payload:                                    |                        |
      |   title: t-<run>                            |                        |
      | as: reader-<run>                            | code: 200              |+
      | method: GET                                 | headers:               |
      | path: /items/test_join_rule_article         |   x-cache-status: MISS |
      | query:                                      | body:                  |
      |   fields: id                                |   data:                |
      |   sort: id                                  |     - id: <run>-a      |
      |   filter: >-                                |     - id: <run>-b      |
      |     {"_or":[                                |                        |
      |     {"title":{"_eq":"t-<run>"}},            |                        |
      |     {"links":{"name":{"_eq":"x-<run>"}}}]}  |                        |

  Scenario: a filter follows the note a link rule looks for
    Given the rows of directus_policies:
      | id       | name         | app_access | admin_access |
      | <policy> | reader-<run> | false      | false        |
    And the rows of directus_permissions:
      | policy   | collection             | action | fields | permissions              |
      | <policy> | test_join_rule_article | read   | *      | {}                       |+
      | <policy> | test_join_rule_link    | read   | *      | {"notes":                |+
      |          |                        |        |        |   {"text":{"_eq":"ok"}}} |
      | <policy> | test_join_rule_note    | read   | *      | {}                       |+
    And the rows of directus_users:
      | id       | email                    | token        |
      | <reader> | reader-<run>@example.com | reader-<run> |
    And the rows of directus_access:
      | id              | user     | policy   |
      | <reader-access> | <reader> | <policy> |
    And the rows of test_join_rule_article:
      | id      | title |
      | <run>-a | one   |
    And the rows of test_join_rule_link:
      | id       | article | name    | status |
      | <run>-a1 | <run>-a | x-<run> | open   |
    And the rows of test_join_rule_note:
      | id       | link     | text |
      | <run>-n1 | <run>-a1 | no   |
    And this read is cached:
      | request                             | response              |
      | as: reader-<run>                    | code: 200             |+
      | method: GET                         | headers:              |
      | path: /items/test_join_rule_article |   x-cache-status: HIT |
      | query:                              | body:                 |
      |   fields: id                        |   data: []            |
      |   filter[links][name][_eq]: x-<run> |                       |
    Then these requests get these responses:
      | request                                   | response               |
      | method: GET                               | code: 200              |+
      | path: /items/test_join_rule_article       | body:                  |
      | query:                                    |   data:                |
      |   fields: id                              |     - id: <run>-a      |
      |   filter[links][name][_eq]: x-<run>       |                        |
      | method: PATCH                             | code: 200              |+
      | path: /items/test_join_rule_note/<run>-n1 |                        |
      | payload:                                  |                        |
      |   text: ok                                |                        |
      | as: reader-<run>                          | code: 200              |+
      | method: GET                               | headers:               |
      | path: /items/test_join_rule_article       |   x-cache-status: MISS |
      | query:                                    | body:                  |
      |   fields: id                              |   data:                |
      |   filter[links][name][_eq]: x-<run>       |     - id: <run>-a      |

  Scenario: a reader with no permission on the links cannot filter or sort by them
    Given the rows of directus_policies:
      | id       | name         | app_access | admin_access |
      | <policy> | reader-<run> | false      | false        |
    And the rows of directus_permissions:
      | policy   | collection             | action | fields | permissions |
      | <policy> | test_join_rule_article | read   | *      | {}          |
    And the rows of directus_users:
      | id       | email                    | token        |
      | <reader> | reader-<run>@example.com | reader-<run> |
    And the rows of directus_access:
      | id              | user     | policy   |
      | <reader-access> | <reader> | <policy> |
    And the rows of test_join_rule_article:
      | id      | title |
      | <run>-a | one   |
    Then these requests get these responses:
      | request                             | response  |
      | as: reader-<run>                    | code: 403 |+
      | method: GET                         |           |
      | path: /items/test_join_rule_article |           |
      | query:                              |           |
      |   filter[links][name][_eq]: x       |           |
      | as: reader-<run>                    | code: 403 |+
      | method: GET                         |           |
      | path: /items/test_join_rule_article |           |
      | query:                              |           |
      |   sort: links.name                  |           |
