Feature: An extension runs sdk commands through the services, on its own knex

  - `context.createServicesSdk({ schema, accountability, knex })` runs
    "@directus/sdk" REST commands on the items routes through the services:
    the query goes through the REST query sanitising, so a command answers the
    `data` REST answers for the same query, dynamic variables included. It
    opens no transaction of its own: the commands share the caller's `knex`,
    and with none each one commits on its own, as REST does.
  - `POST /services-sdk-probe/run` calls each `[name, ...args]` of `commands`
    as the sdk command of that name, runs them in order through one services
    sdk, and answers their outputs in `data`. With `transaction`, they run on
    one `database.transaction()` the probe opens; with `throw_after`, the
    probe throws once they all ran, and answers the message with a 500, as it
    answers any command that throws.
  - The feature runs against an instance of its own. services_sdk_notes holds
    a `label`, a `batch` and a `due` timestamp; each scenario writes its rows
    in a batch of its own.
  - A Given states the database rows a scenario starts from; the rows are
    written straight into the database. `<run>` stands for a value unique to
    the scenario, and any other `<name>` for a uuid of its own. A request
    authenticates as the admin.

  Scenario: a read answers the REST data for the same $NOW filter
    Given the rows of services_sdk_notes:
      | id       | label  | batch | due                      |
      | <past>   | past   | <run> | 2000-01-01T00:00:00.000Z |
      | <future> | future | <run> | 2100-01-01T00:00:00.000Z |
    Then these requests get these responses:
      | request                         | response              |
      | method: GET                     | code: 200             |+
      | path: /items/services_sdk_notes | body:                 |
      | query:                          |   data:               |
      |   fields: label                 |     - label: future   |
      |   filter[batch][_eq]: <run>     |                       |
      |   filter[due][_gt]: $NOW        |                       |
      | method: POST                    | code: 200             |+
      | path: /services-sdk-probe/run   | body:                 |
      | payload:                        |   data:               |
      |   commands:                     |     - - label: future |
      |     - - readItems               |                       |
      |       - services_sdk_notes      |                       |
      |       - fields: [label]         |                       |
      |         filter:                 |                       |
      |           batch: <run>          |                       |
      |           due:                  |                       |
      |             _gt: $NOW           |                       |

  Scenario: a create reads back what the REST create answers
    Then these requests get these responses:
      | request                         | response            |
      | method: POST                    | code: 200           |+
      | path: /items/services_sdk_notes | body:               |
      | query:                          |   data:             |
      |   fields: label,batch           |     label: by-rest  |
      | payload:                        |     batch: <run>    |
      |   label: by-rest                |                     |
      |   batch: <run>                  |                     |
      | method: POST                    | code: 200           |+
      | path: /services-sdk-probe/run   | body:               |
      | payload:                        |   data:             |
      |   commands:                     |     - label: by-sdk |
      |     - - createItem              |       batch: <run>  |
      |       - services_sdk_notes      |                     |
      |       - label: by-sdk           |                     |
      |         batch: <run>            |                     |
      |       - fields: [label, batch]  |                     |

  Scenario: a throw in the caller's transaction rolls every command back
    Then these requests get these responses:
      | request                         | response                       |
      | method: POST                    | code: 500                      |+
      | path: /services-sdk-probe/run   | body:                          |
      | payload:                        |   message: >-                  |
      |   transaction: true             |     The probe throws after its |
      |   throw_after: true             |     commands                   |
      |   commands:                     |                                |
      |     - - createItem              |                                |
      |       - services_sdk_notes      |                                |
      |       - label: first            |                                |
      |         batch: <run>            |                                |
      |     - - createItem              |                                |
      |       - services_sdk_notes      |                                |
      |       - label: second           |                                |
      |         batch: <run>            |                                |
      | method: GET                     | code: 200                      |+
      | path: /items/services_sdk_notes | body:                          |
      | query:                          |   data: []                     |
      |   fields: label                 |                                |
      |   filter[batch][_eq]: <run>     |                                |

  Scenario: with no knex each command commits on its own, as REST does
    Then these requests get these responses:
      | request                         | response                       |
      | method: POST                    | code: 500                      |+
      | path: /services-sdk-probe/run   | body:                          |
      | payload:                        |   message: >-                  |
      |   transaction: false            |     The probe throws after its |
      |   throw_after: true             |     commands                   |
      |   commands:                     |                                |
      |     - - createItem              |                                |
      |       - services_sdk_notes      |                                |
      |       - label: first            |                                |
      |         batch: <run>            |                                |
      |     - - createItem              |                                |
      |       - services_sdk_notes      |                                |
      |       - label: second           |                                |
      |         batch: <run>            |                                |
      | method: GET                     | code: 200                      |+
      | path: /items/services_sdk_notes | body:                          |
      | query:                          |   data:                        |
      |   fields: label                 |     - label: first             |
      |   filter[batch][_eq]: <run>     |     - label: second            |
      |   sort: label                   |                                |

  Scenario: a query key the routes do not read is refused, named
    Then these requests get these responses:
      | request                       | response                            |
      | method: POST                  | code: 500                           |+
      | path: /services-sdk-probe/run | body:                               |
      | payload:                      |   message: >-                       |
      |   commands:                   |     The services sdk reads no query |
      |     - - readItems             |     "meta" on "GET"                 |
      |       - services_sdk_notes    |     "/items/services_sdk_notes"     |
      |       - meta: total_count     |                                     |
