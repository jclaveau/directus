Feature: A read on a transaction reads what it wrote, and caches none of it

  - `POST /query-syntax-version-probe/run` builds the `service` named, on
    `collection`, with `query_syntax_version`, calls each `[name, ...args]` of
    `calls` on it in order and answers their outputs in `data`.
    `transaction: true` runs the calls in one transaction, rolled back after
    the last, and a call throwing a Directus error answers `error: <its code>`
    as its output. `as: <user>` builds the service with that user's
    accountability, on the request's ip: it shares the cache key of the
    user's own requests. `AccessService.createOne` runs createOne on an
    AccessService built with the request's accountability, and
    `knex.insert` inserts a row through the transaction, so no service
    clears a cache after it.
  - A read's dynamic variables read their data through the service's knex,
    and the policies, permissions, roles and global access it reads through
    a transaction are neither read from nor stored in the permissions cache.
  - The feature runs against an instance of its own.
    read_in_transaction_notes holds a `label`.
  - A Given states the database rows a scenario starts from; the rows are
    written straight into the database. `<run>` stands for a value unique to
    the scenario, `<admin>` for the admin's id, and any other `<name>` for a
    uuid of its own. A request authenticates as the admin, unless its `as`
    names a user's token.

  Scenario: a $CURRENT_USER filter in a transaction reads its own write, in both syntaxes
    Then these requests get these responses:
      | request                                   | response                    |
      | method: POST                              | code: 200                   |+
      | path: /query-syntax-version-probe/run     | body:                       |
      | payload:                                  |   data:                     |
      |   service: ItemsService                   |     - <admin>               |
      |   collection: directus_users              |     - - first_name: q-<run> |
      |   query_syntax_version: 2                 |                             |
      |   transaction: true                       |                             |
      |   calls:                                  |                             |
      |     - - updateOne                         |                             |
      |       - <admin>                           |                             |
      |       - first_name: q-<run>               |                             |
      |     - - readByQuery                       |                             |
      |       - fields: [first_name]              |                             |
      |         filter:                           |                             |
      |           id: { _eq: <admin> }            |                             |
      |           first_name:                     |                             |
      |             _eq: $CURRENT_USER.first_name |                             |
      | method: POST                              | code: 200                   |+
      | path: /query-syntax-version-probe/run     | body:                       |
      | payload:                                  |   data:                     |
      |   service: ItemsService                   |     - <admin>               |
      |   collection: directus_users              |     - - first_name: q-<run> |
      |   query_syntax_version: 1                 |                             |
      |   transaction: true                       |                             |
      |   calls:                                  |                             |
      |     - - updateOne                         |                             |
      |       - <admin>                           |                             |
      |       - first_name: q-<run>               |                             |
      |     - - readByQuery                       |                             |
      |       - fields: [first_name]              |                             |
      |         filter:                           |                             |
      |           id: { _eq: <admin> }            |                             |
      |           first_name:                     |                             |
      |             _eq: $CURRENT_USER.first_name |                             |

  Scenario: a read on a transaction sees its own access; a rolled-back one grants nothing
    Given the rows of directus_policies:
      | id              | name         | app_access | admin_access |
      | <reader-policy> | reader-<run> | false      | false        |
    And the rows of directus_permissions:
      | policy          | collection                | action | fields |
      | <reader-policy> | read_in_transaction_notes | read   | *      |
    And the rows of directus_users:
      | id       | email              | token          |
      | <reader> | reader-<run>@x.com | <reader-token> |
    And the rows of read_in_transaction_notes:
      | id      | label |
      | <run>-a | a     |
    Then these requests get these responses:
      | request                                  | response         |
      | as: <reader-token>                       | code: 403        |+
      | method: GET                              |                  |
      | path: /items/read_in_transaction_notes   |                  |
      | method: POST                             | code: 200        |+
      | path: /query-syntax-version-probe/run    | body:            |
      | payload:                                 |   data:          |
      |   service: ItemsService                  |     - <grant>    |
      |   collection: read_in_transaction_notes  |     - - label: a |
      |   transaction: true                      |                  |
      |   as: <reader>                           |                  |
      |   calls:                                 |                  |
      |     - - AccessService.createOne          |                  |
      |       - id: <grant>                      |                  |
      |         user: <reader>                   |                  |
      |         policy: <reader-policy>          |                  |
      |     - [readByQuery, { fields: [label] }] |                  |
      | method: POST                             | code: 200        |+
      | path: /query-syntax-version-probe/run    | body:            |
      | payload:                                 |   data:          |
      |   service: ItemsService                  |     - null       |
      |   collection: read_in_transaction_notes  |     - - label: a |
      |   transaction: true                      |                  |
      |   as: <reader>                           |                  |
      |   calls:                                 |                  |
      |     - - knex.insert                      |                  |
      |       - directus_access                  |                  |
      |       - id: <grant>                      |                  |
      |         user: <reader>                   |                  |
      |         policy: <reader-policy>          |                  |
      |     - [readByQuery, { fields: [label] }] |                  |
      | as: <reader-token>                       | code: 403        |+
      | method: GET                              |                  |
      | path: /items/read_in_transaction_notes   |                  |
      | query:                                   |                  |
      |   fields: label                          |                  |
