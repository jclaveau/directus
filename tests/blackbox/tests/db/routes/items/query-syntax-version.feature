Feature: A service reads its query in the syntax its querySyntaxVersion names

  - `new ItemsService(collection, { schema, accountability, querySyntaxVersion })`
    reads a query in syntax 1, today's, or in syntax 2, the "@directus/sdk"
    one (`fields: [label]`, `groupBy`), read as REST reads its query string:
    dynamic variables resolved, "true" read as true, "null" as null. A call's
    own `querySyntaxVersion` option, a read's or a write by query's, wins over
    the service's; a write reading no query refuses one. Syntax 1 resolves the
    dynamic variables as syntax 2 does, on every field, and leaves "true" and
    "null" the text.
  - `POST /query-syntax-version-probe/run` builds the `service` named, on
    `collection`, with `query_syntax_version`, calls each `[name, ...args]` of
    `calls` on it in order and answers their outputs in `data`. A service it
    cannot build or a call that throws answers its message with the error's
    status, a 500 when it has none.
  - The feature runs against an instance of its own, with QUERY_LIMIT_DEFAULT
    2 and QUERY_LIMIT_MAX 10. query_syntax_version_notes holds a `label`, a
    `batch`, a `due` timestamp and an `owner` uuid; each scenario writes its
    rows in a batch of its own.
  - A Given states the database rows a scenario starts from; the rows are
    written straight into the database. `<run>` stands for a value unique to
    the scenario, `<admin>` for the admin's id, and any other `<name>` for a
    uuid of its own. A request authenticates as the admin, unless its `as`
    names a user's token.

  Scenario: a syntax 2 read answers the REST data for the same $NOW filter
    Given the rows of query_syntax_version_notes:
      | id      | label | batch | due                      |
      | <old>   | old   | <run> | 2000-01-01T00:00:00.000Z |
      | <later> | later | <run> | 2100-01-01T00:00:00.000Z |
    Then these requests get these responses:
      | request                                  | response             |
      | method: GET                              | code: 200            |+
      | path: /items/query_syntax_version_notes  | body:                |
      | query:                                   |   data:              |
      |   fields: label                          |     - label: later   |
      |   filter[batch][_eq]: <run>              |                      |
      |   filter[due][_gt]: $NOW                 |                      |
      | method: POST                             | code: 200            |+
      | path: /query-syntax-version-probe/run    | body:                |
      | payload:                                 |   data:              |
      |   service: ItemsService                  |     - - label: later |
      |   collection: query_syntax_version_notes |                      |
      |   query_syntax_version: 2                |                      |
      |   calls:                                 |                      |
      |     - - readByQuery                      |                      |
      |       - fields: [label]                  |                      |
      |         filter:                          |                      |
      |           batch: { _eq: <run> }          |                      |
      |           due: { _gt: $NOW }             |                      |

  Scenario: a syntax 2 deleteByQuery deletes the rows its $NOW filter reads
    Given the rows of query_syntax_version_notes:
      | id      | label | batch | due                      |
      | <old>   | old   | <run> | 2000-01-01T00:00:00.000Z |
      | <later> | later | <run> | 2100-01-01T00:00:00.000Z |
    Then these requests get these responses:
      | request                                  | response           |
      | method: POST                             | code: 200          |+
      | path: /query-syntax-version-probe/run    | body:              |
      | payload:                                 |   data:            |
      |   service: ItemsService                  |     - - <old>      |
      |   collection: query_syntax_version_notes |                    |
      |   query_syntax_version: 2                |                    |
      |   calls:                                 |                    |
      |     - - deleteByQuery                    |                    |
      |       - filter:                          |                    |
      |           batch: { _eq: <run> }          |                    |
      |           due: { _lt: $NOW }             |                    |
      | method: GET                              | code: 200          |+
      | path: /items/query_syntax_version_notes  | body:              |
      | query:                                   |   data:            |
      |   fields: label                          |     - label: later |
      |   filter[batch][_eq]: <run>              |                    |

  Scenario: a syntax 2 updateByQuery updates the rows its $NOW filter reads
    Given the rows of query_syntax_version_notes:
      | id      | label | batch | due                      |
      | <old>   | old   | <run> | 2000-01-01T00:00:00.000Z |
      | <later> | later | <run> | 2100-01-01T00:00:00.000Z |
    Then these requests get these responses:
      | request                                  | response             |
      | method: POST                             | code: 200            |+
      | path: /query-syntax-version-probe/run    | body:                |
      | payload:                                 |   data:              |
      |   service: ItemsService                  |     - - <old>        |
      |   collection: query_syntax_version_notes |                      |
      |   query_syntax_version: 2                |                      |
      |   calls:                                 |                      |
      |     - - updateByQuery                    |                      |
      |       - filter:                          |                      |
      |           batch: { _eq: <run> }          |                      |
      |           due: { _lt: $NOW }             |                      |
      |       - label: overdue                   |                      |
      | method: GET                              | code: 200            |+
      | path: /items/query_syntax_version_notes  | body:                |
      | query:                                   |   data:              |
      |   fields: label                          |     - label: later   |
      |   filter[batch][_eq]: <run>              |     - label: overdue |
      |   sort: label                            |                      |

  Scenario: a syntax 2 read reads "null" as null
    Given the rows of query_syntax_version_notes:
      | id      | label | batch | due                      |
      | <none>  | null  | <run> | 2000-01-01T00:00:00.000Z |
      | <later> | later | <run> | 2100-01-01T00:00:00.000Z |
    Then these requests get these responses:
      | request                                  | response            |
      | method: POST                             | code: 200           |+
      | path: /query-syntax-version-probe/run    | body:               |
      | payload:                                 |   data:             |
      |   service: ItemsService                  |     - - label: null |
      |   collection: query_syntax_version_notes |                     |
      |   query_syntax_version: 2                |                     |
      |   calls:                                 |                     |
      |     - - readByQuery                      |                     |
      |       - fields: [label]                  |                     |
      |         filter:                          |                     |
      |           batch: { _eq: <run> }          |                     |
      |           label: { _eq: 'null' }         |                     |

  Scenario: a syntax 2 readMany with no limit reads every key asked
    Given the rows of query_syntax_version_notes:
      | id      | label | batch | due                      |
      | <old>   | old   | <run> | 2000-01-01T00:00:00.000Z |
      | <mid>   | mid   | <run> | 2050-01-01T00:00:00.000Z |
      | <later> | later | <run> | 2100-01-01T00:00:00.000Z |
    Then these requests get these responses:
      | request                                  | response             |
      | method: POST                             | code: 200            |+
      | path: /query-syntax-version-probe/run    | body:                |
      | payload:                                 |   data:              |
      |   service: ItemsService                  |     - - label: later |
      |   collection: query_syntax_version_notes |       - label: mid   |
      |   query_syntax_version: 2                |       - label: old   |
      |   calls:                                 |     - - label: later |
      |     - - readMany                         |                      |
      |       - [<old>, <mid>, <later>]          |                      |
      |       - fields: [label]                  |                      |
      |         sort: [label]                    |                      |
      |     - - readMany                         |                      |
      |       - [<old>, <mid>, <later>]          |                      |
      |       - fields: [label]                  |                      |
      |         sort: [label]                    |                      |
      |         limit: 1                         |                      |
      | method: SEARCH                           | code: 200            |+
      | path: /items/query_syntax_version_notes  | body:                |
      | payload:                                 |   data:              |
      |   keys: [<old>, <mid>, <later>]          |     - label: later   |
      |   query:                                 |     - label: mid     |
      |     fields: [label]                      |                      |
      |     sort: [label]                        |                      |

  Scenario: a syntax 1 read resolves $NOW on a date field
    Given the rows of query_syntax_version_notes:
      | id      | label | batch | due                      |
      | <old>   | old   | <run> | 2000-01-01T00:00:00.000Z |
      | <later> | later | <run> | 2100-01-01T00:00:00.000Z |
    Then these requests get these responses:
      | request                                  | response             |
      | method: POST                             | code: 200            |+
      | path: /query-syntax-version-probe/run    | body:                |
      | payload:                                 |   data:              |
      |   service: ItemsService                  |     - - label: later |
      |   collection: query_syntax_version_notes |                      |
      |   query_syntax_version: 1                |                      |
      |   calls:                                 |                      |
      |     - - readByQuery                      |                      |
      |       - fields: [label]                  |                      |
      |         filter:                          |                      |
      |           batch: { _eq: <run> }          |                      |
      |           due: { _gt: $NOW }             |                      |

  Scenario: a syntax 1 read resolves $NOW(-100 years) on a date field, as REST does
    Given the rows of query_syntax_version_notes:
      | id      | label | batch | due                      |
      | <old>   | old   | <run> | 2000-01-01T00:00:00.000Z |
      | <later> | later | <run> | 2100-01-01T00:00:00.000Z |
    Then these requests get these responses:
      | request                                  | response             |
      | method: POST                             | code: 200            |+
      | path: /query-syntax-version-probe/run    | body:                |
      | payload:                                 |   data:              |
      |   service: ItemsService                  |     - - label: later |
      |   collection: query_syntax_version_notes |       - label: old   |
      |   query_syntax_version: 1                |                      |
      |   calls:                                 |                      |
      |     - - readByQuery                      |                      |
      |       - fields: [label]                  |                      |
      |         filter:                          |                      |
      |           batch: { _eq: <run> }          |                      |
      |           due: { _gt: $NOW(-100 years) } |                      |
      |         sort: [label]                    |                      |

  Scenario: a syntax 1 read resolves $NOW on a text field, as syntax 2 does
    Given the rows of query_syntax_version_notes:
      | id      | label | batch | due                      |
      | <now>   | $NOW  | <run> | 2000-01-01T00:00:00.000Z |
      | <later> | later | <run> | 2100-01-01T00:00:00.000Z |
    Then these requests get these responses:
      | request                                  | response  |
      | method: POST                             | code: 200 |+
      | path: /query-syntax-version-probe/run    | body:     |
      | payload:                                 |   data:   |
      |   service: ItemsService                  |     - []  |
      |   collection: query_syntax_version_notes |           |
      |   query_syntax_version: 1                |           |
      |   calls:                                 |           |
      |     - - readByQuery                      |           |
      |       - fields: [label]                  |           |
      |         filter:                          |           |
      |           batch: { _eq: <run> }          |           |
      |           label: { _eq: $NOW }           |           |
      | method: POST                             | code: 200 |+
      | path: /query-syntax-version-probe/run    | body:     |
      | payload:                                 |   data:   |
      |   service: ItemsService                  |     - []  |
      |   collection: query_syntax_version_notes |           |
      |   query_syntax_version: 2                |           |
      |   calls:                                 |           |
      |     - - readByQuery                      |           |
      |       - fields: [label]                  |           |
      |         filter:                          |           |
      |           batch: { _eq: <run> }          |           |
      |           label: { _eq: $NOW }           |           |

  Scenario: a syntax 1 read splits a $NOW list of _between, as syntax 2 does
    Given the rows of query_syntax_version_notes:
      | id      | label | batch | due                      |
      | <old>   | old   | <run> | 2000-01-01T00:00:00.000Z |
      | <later> | later | <run> | 2100-01-01T00:00:00.000Z |
    Then these requests get these responses:
      | request                                     | response           |
      | method: POST                                | code: 200          |+
      | path: /query-syntax-version-probe/run       | body:              |
      | payload:                                    |   data:            |
      |   service: ItemsService                     |     - - label: old |
      |   collection: query_syntax_version_notes    |                    |
      |   query_syntax_version: 1                   |                    |
      |   calls:                                    |                    |
      |     - - readByQuery                         |                    |
      |       - fields: [label]                     |                    |
      |         filter:                             |                    |
      |           batch: { _eq: <run> }             |                    |
      |           due:                              |                    |
      |             _between: $NOW(-100 years),$NOW |                    |
      | method: POST                                | code: 200          |+
      | path: /query-syntax-version-probe/run       | body:              |
      | payload:                                    |   data:            |
      |   service: ItemsService                     |     - - label: old |
      |   collection: query_syntax_version_notes    |                    |
      |   query_syntax_version: 2                   |                    |
      |   calls:                                    |                    |
      |     - - readByQuery                         |                    |
      |       - fields: [label]                     |                    |
      |         filter:                             |                    |
      |           batch: { _eq: <run> }             |                    |
      |           due:                              |                    |
      |             _between: $NOW(-100 years),$NOW |                    |

  Scenario: a syntax 1 read resolves $CURRENT_USER and its fields, as syntax 2 does
    Given the rows of query_syntax_version_notes:
      | id      | label             | batch | due                      | owner   |
      | <mine>  | admin@default.com | <run> | 2000-01-01T00:00:00.000Z | <admin> |
      | <other> | other             | <run> | 2000-01-01T00:00:00.000Z | <user>  |
    Then these requests get these responses:
      | request                                  | response                         |
      | method: POST                             | code: 200                        |+
      | path: /query-syntax-version-probe/run    | body:                            |
      | payload:                                 |   data:                          |
      |   service: ItemsService                  |     - - label: admin@default.com |
      |   collection: query_syntax_version_notes |     - - label: admin@default.com |
      |   query_syntax_version: 1                |                                  |
      |   calls:                                 |                                  |
      |     - - readByQuery                      |                                  |
      |       - fields: [label]                  |                                  |
      |         filter:                          |                                  |
      |           batch: { _eq: <run> }          |                                  |
      |           owner: { _eq: $CURRENT_USER }  |                                  |
      |     - - readByQuery                      |                                  |
      |       - fields: [label]                  |                                  |
      |         filter:                          |                                  |
      |           batch: { _eq: <run> }          |                                  |
      |           label:                         |                                  |
      |             _eq: $CURRENT_USER.email     |                                  |
      | method: POST                             | code: 200                        |+
      | path: /query-syntax-version-probe/run    | body:                            |
      | payload:                                 |   data:                          |
      |   service: ItemsService                  |     - - label: admin@default.com |
      |   collection: query_syntax_version_notes |     - - label: admin@default.com |
      |   query_syntax_version: 2                |                                  |
      |   calls:                                 |                                  |
      |     - - readByQuery                      |                                  |
      |       - fields: [label]                  |                                  |
      |         filter:                          |                                  |
      |           batch: { _eq: <run> }          |                                  |
      |           owner: { _eq: $CURRENT_USER }  |                                  |
      |     - - readByQuery                      |                                  |
      |       - fields: [label]                  |                                  |
      |         filter:                          |                                  |
      |           batch: { _eq: <run> }          |                                  |
      |           label:                         |                                  |
      |             _eq: $CURRENT_USER.email     |                                  |

  Scenario: a $CURRENT_USER field the user cannot read is a 400 in every syntax
    Given the rows of directus_policies:
      | id       | name         | app_access | admin_access |
      | <reader> | reader-<run> | false      | false        |
    And the rows of directus_permissions:
      | policy   | collection                 | action | fields   |
      | <reader> | query_syntax_version_notes | read   | *        |
      | <reader> | directus_users             | read   | id,email |
    And the rows of directus_users:
      | id     | email              | first_name | token   |
      | <user> | reader-<run>@x.com | ada        | <token> |
    And the rows of directus_access:
      | id       | user   | policy   |
      | <access> | <user> | <reader> |
    Then these requests get these responses:
      | request                                    | response                   |
      | as: <token>                                | code: 400                  |+
      | method: GET                                | body:                      |
      | path: /items/query_syntax_version_notes    |   errors:                  |
      | query:                                     |     - message: >-          |
      |   fields: label                            |         Invalid query.     |
      |   filter[label][_eq]: >-                   |         Invalid filter     |
      |     $CURRENT_USER.first_name               |         object.            |
      | as: <token>                                | code: 400                  |+
      | method: POST                               | body:                      |
      | path: /query-syntax-version-probe/run      |   message: >-              |
      | payload:                                   |     Invalid query. Invalid |
      |   service: ItemsService                    |     filter object.         |
      |   collection: query_syntax_version_notes   |                            |
      |   query_syntax_version: 1                  |                            |
      |   calls:                                   |                            |
      |     - - readByQuery                        |                            |
      |       - fields: [label]                    |                            |
      |         filter:                            |                            |
      |           label:                           |                            |
      |             _eq: $CURRENT_USER.first_name  |                            |
      | as: <token>                                | code: 400                  |+
      | method: POST                               | body:                      |
      | path: /query-syntax-version-probe/run      |   message: >-              |
      | payload:                                   |     Invalid query. Invalid |
      |   service: ItemsService                    |     filter object.         |
      |   collection: query_syntax_version_notes   |                            |
      |   query_syntax_version: 2                  |                            |
      |   calls:                                   |                            |
      |     - - readByQuery                        |                            |
      |       - fields: [label]                    |                            |
      |         filter:                            |                            |
      |           label:                           |                            |
      |             _eq: $CURRENT_USER.first_name  |                            |

  Scenario: a syntax 1 deleteByQuery deletes the rows its $NOW filter reads
    Given the rows of query_syntax_version_notes:
      | id      | label | batch | due                      |
      | <old>   | old   | <run> | 2000-01-01T00:00:00.000Z |
      | <later> | later | <run> | 2100-01-01T00:00:00.000Z |
    Then these requests get these responses:
      | request                                  | response           |
      | method: POST                             | code: 200          |+
      | path: /query-syntax-version-probe/run    | body:              |
      | payload:                                 |   data:            |
      |   service: ItemsService                  |     - - <old>      |
      |   collection: query_syntax_version_notes |                    |
      |   query_syntax_version: 1                |                    |
      |   calls:                                 |                    |
      |     - - deleteByQuery                    |                    |
      |       - filter:                          |                    |
      |           batch: { _eq: <run> }          |                    |
      |           due: { _lt: $NOW }             |                    |
      | method: GET                              | code: 200          |+
      | path: /items/query_syntax_version_notes  | body:              |
      | query:                                   |   data:            |
      |   fields: label                          |     - label: later |
      |   filter[batch][_eq]: <run>              |                    |

  Scenario: a syntax 1 deleteByQuery reads a call's querySyntaxVersion 2
    Given the rows of query_syntax_version_notes:
      | id      | label | batch | due                      |
      | <none>  | null  | <run> | 2000-01-01T00:00:00.000Z |
      | <later> | later | <run> | 2100-01-01T00:00:00.000Z |
    Then these requests get these responses:
      | request                                  | response           |
      | method: POST                             | code: 200          |+
      | path: /query-syntax-version-probe/run    | body:              |
      | payload:                                 |   data:            |
      |   service: ItemsService                  |     - - <none>     |
      |   collection: query_syntax_version_notes |                    |
      |   query_syntax_version: 1                |                    |
      |   calls:                                 |                    |
      |     - - deleteByQuery                    |                    |
      |       - filter:                          |                    |
      |           batch: { _eq: <run> }          |                    |
      |           label: { _eq: 'null' }         |                    |
      |       - querySyntaxVersion: 2            |                    |
      | method: GET                              | code: 200          |+
      | path: /items/query_syntax_version_notes  | body:              |
      | query:                                   |   data:            |
      |   fields: label                          |     - label: later |
      |   filter[batch][_eq]: <run>              |                    |

  Scenario: a syntax 1 updateByQuery reads a call's querySyntaxVersion 2
    Given the rows of query_syntax_version_notes:
      | id      | label | batch | due                      |
      | <none>  | null  | <run> | 2000-01-01T00:00:00.000Z |
      | <later> | later | <run> | 2100-01-01T00:00:00.000Z |
    Then these requests get these responses:
      | request                                  | response             |
      | method: POST                             | code: 200            |+
      | path: /query-syntax-version-probe/run    | body:                |
      | payload:                                 |   data:              |
      |   service: ItemsService                  |     - - <none>       |
      |   collection: query_syntax_version_notes |                      |
      |   query_syntax_version: 1                |                      |
      |   calls:                                 |                      |
      |     - - updateByQuery                    |                      |
      |       - filter:                          |                      |
      |           batch: { _eq: <run> }          |                      |
      |           label: { _eq: 'null' }         |                      |
      |       - label: unnamed                   |                      |
      |       - querySyntaxVersion: 2            |                      |
      | method: GET                              | code: 200            |+
      | path: /items/query_syntax_version_notes  | body:                |
      | query:                                   |   data:              |
      |   fields: label                          |     - label: later   |
      |   filter[batch][_eq]: <run>              |     - label: unnamed |
      |   sort: label                            |                      |

  Scenario: a write reading no query refuses a querySyntaxVersion, named
    Given the rows of query_syntax_version_notes:
      | id    | label | batch | due                      |
      | <old> | old   | <run> | 2000-01-01T00:00:00.000Z |
    Then these requests get these responses:
      | request                                  | response                 |
      | method: POST                             | code: 500                |+
      | path: /query-syntax-version-probe/run    | body:                    |
      | payload:                                 |   message: >-            |
      |   service: ItemsService                  |     updateMany reads no  |
      |   collection: query_syntax_version_notes |     query: only          |
      |   query_syntax_version: 1                |     updateByQuery and    |
      |   calls:                                 |     deleteByQuery read a |
      |     - - updateMany                       |     querySyntaxVersion   |
      |       - [<old>]                          |                          |
      |       - label: renamed                   |                          |
      |       - querySyntaxVersion: 3            |                          |
      | method: GET                              | code: 200                |+
      | path: /items/query_syntax_version_notes  | body:                    |
      | query:                                   |   data:                  |
      |   fields: label                          |     - label: old         |
      |   filter[batch][_eq]: <run>              |                          |

  Scenario: a syntax 2 VersionsService finds the version keyed "null"
    Given the rows of directus_versions:
      | id        | key    | collection                 | item   | delta             |
      | <version> | "null" | query_syntax_version_notes | <note> | {"label":"draft"} |
    Then these requests get these responses:
      | request                               | response             |
      | method: POST                          | code: 200            |+
      | path: /query-syntax-version-probe/run | body:                |
      | payload:                              |   data:              |
      |   service: VersionsService            |     - - label: draft |
      |   query_syntax_version: 2             |                      |
      |   calls:                              |                      |
      |     - - getVersionSaves               |                      |
      |       - "null"                        |                      |
      |       - query_syntax_version_notes    |                      |
      |       - <note>                        |                      |

  Scenario: a VersionsService finds the version keyed $NOW, the key read as the text
    Given the rows of directus_versions:
      | id        | key  | collection                 | item   | delta             |
      | <version> | $NOW | query_syntax_version_notes | <note> | {"label":"draft"} |
    Then these requests get these responses:
      | request                               | response             |
      | method: POST                          | code: 200            |+
      | path: /query-syntax-version-probe/run | body:                |
      | payload:                              |   data:              |
      |   service: VersionsService            |     - - label: draft |
      |   query_syntax_version: 1             |                      |
      |   calls:                              |                      |
      |     - - getVersionSaves               |                      |
      |       - $NOW                          |                      |
      |       - query_syntax_version_notes    |                      |
      |       - <note>                        |                      |

  Scenario: a deep filter on $CURRENT_USER.title narrows the rows a user may read
    Given the rows of directus_policies:
      | id       | name         | app_access | admin_access |
      | <reader> | reader-<run> | false      | false        |
    And the rows of directus_permissions:
      | policy   | collection     | action | fields | permissions                 |
      | <reader> | directus_roles | read   | *      |                             |+
      | <reader> | directus_users | read   | *      | {"_or":[                    |+
      |          |                |        |        | {"email":{                  |
      |          |                |        |        |  "_starts_with":"shown-"}}, |
      |          |                |        |        | {"id":{                     |
      |          |                |        |        |  "_eq":"$CURRENT_USER"}}]}  |
    And the rows of directus_roles:
      | id     | name       |
      | <team> | team-<run> |
    And the rows of directus_users:
      | id            | email               | title               | role   | token   |
      | <first>       | shown-a-<run>@x.com |                     | <team> |         |
      | <second>      | shown-b-<run>@x.com |                     | <team> |         |
      | <hidden>      | hidden-<run>@x.com  |                     | <team> |         |
      | <reader-user> | reader-<run>@x.com  | shown-a-<run>@x.com |        | <token> |
    And the rows of directus_access:
      | id              | user          | policy   |
      | <reader-access> | <reader-user> | <reader> |
    Then these requests get these responses:
      | request                            | response                           |
      | as: <token>                        | code: 200                          |+
      | method: GET                        | body:                              |
      | path: /roles/<team>                |   data:                            |
      | query:                             |     users:                         |
      |   fields: users.email              |       - email: shown-a-<run>@x.com |
      |   deep:                            |                                    |
      |     users:                         |                                    |
      |       _filter:                     |                                    |
      |         email:                     |                                    |
      |           _eq: $CURRENT_USER.title |                                    |

  Scenario: an admin's deep filter on $CURRENT_USER.email reads no other user's row
    Given the rows of directus_roles:
      | id       | name         |
      | <others> | others-<run> |
    And the rows of directus_users:
      | id      | email             | role     |
      | <other> | other-<run>@x.com | <others> |
    Then these requests get these responses:
      | request                                  | response        |
      | method: GET                              | code: 200       |+
      | path: /roles/<others>                    | body:           |
      | query:                                   |   data:         |
      |   fields: users.email                    |     users: []   |
      |   deep:                                  |                 |
      |     users:                               |                 |
      |       _filter:                           |                 |
      |         email:                           |                 |
      |           _eq: $CURRENT_USER.email       |                 |
      | method: POST                             | code: 200       |+
      | path: /query-syntax-version-probe/run    | body:           |
      | payload:                                 |   data:         |
      |   service: ItemsService                  |     - users: [] |
      |   collection: directus_roles             |     - users: [] |
      |   query_syntax_version: 2                |                 |
      |   calls:                                 |                 |
      |     - - readOne                          |                 |
      |       - <others>                         |                 |
      |       - fields: [{ users: [email] }]     |                 |
      |         deep:                            |                 |
      |           users:                         |                 |
      |             _filter:                     |                 |
      |               email:                     |                 |
      |                 _eq: $CURRENT_USER.email |                 |
      |     - - readOne                          |                 |
      |       - <others>                         |                 |
      |       - fields: [users.email]            |                 |
      |         deep:                            |                 |
      |           users:                         |                 |
      |             _filter:                     |                 |
      |               email:                     |                 |
      |                 _eq: $CURRENT_USER.email |                 |
      |       - querySyntaxVersion: 1            |                 |

  Scenario: a query syntax version no service reads is refused, named
    Then these requests get these responses:
      | request                                  | response                 |
      | method: POST                             | code: 500                |+
      | path: /query-syntax-version-probe/run    | body:                    |
      | payload:                                 |   message: >-            |
      |   service: ItemsService                  |     No query syntax      |
      |   collection: query_syntax_version_notes |     version 3: a service |
      |   query_syntax_version: 3                |     reads 1 or 2         |
      |   calls:                                 |                          |
      |     - - readByQuery                      |                          |
      |       - {}                               |                          |

  Scenario: a query key the items routes do not read is a 400, named
    Then these requests get these responses:
      | request                                  | response                   |
      | method: POST                             | code: 400                  |+
      | path: /query-syntax-version-probe/run    | body:                      |
      | payload:                                 |   message: >-              |
      |   service: ItemsService                  |     Invalid query. Query   |
      |   collection: query_syntax_version_notes |     syntax version 2 reads |
      |   query_syntax_version: 2                |     no query key "meta".   |
      |   calls:                                 |                            |
      |     - - readByQuery                      |                            |
      |       - meta: total_count                |                            |
