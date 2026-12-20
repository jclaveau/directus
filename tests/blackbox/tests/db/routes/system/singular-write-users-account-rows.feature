Feature: The rows a users payload names by id are written once, or refused

  - An address may nest its identities: each is one row, wherever the payload
    lists it. Rows contradicting each other are refused, naming the row.
  - A row of another account is never moved by naming its id (28 A).
  - A list is the account's full set: a row it leaves out is removed.
  - A row sent as it is stored is left unwritten, whatever the case of its ids
    or the key order of its JSON (247 C). What changes a value is refused: an
    identity is the proof a login left (168 A).
  - A request authenticates as the admin, or with the token its `as` cell
    holds. `<run>` stands for a value unique to the scenario. A response cell
    states the keys it checks.

  Scenario: an identity nested under an address contradicts no other row
    Given the rows of directus_users:
      | id      |
      | <own>   |
      | <other> |
    And the rows of directus_user_emails:
      | id      | user  | address                 | contact |
      | <work>  | <own> | work-<run>@example.com  | true    |
      | <spare> | <own> | spare-<run>@example.com | false   |
    And the rows of directus_user_identities:
      | id       | user  | kind   | value   | email  |
      | <google> | <own> | google | g-<run> | <work> |
    Then these requests get these responses:
      | request                              | response                                 |
      | method: POST                         | code: 400                                |+
      | path: /users                         | body:                                    |
      | payload:                             |   errors:                                |
      |   emails:                            |     - message: >-                        |
      |     - address: new-<run>@example.com |         Invalid payload. The             |
      |       identities:                    |         "email" of a nested              |
      |         - kind: google               |         identity is the                  |
      |           value: new-<run>           |         address holding it,              |
      |           email: <work>              |         not "<work>".                    |
      | method: POST                         | code: 400                                |+
      | path: /users                         | body:                                    |
      | payload:                             |   errors:                                |
      |   emails:                            |     - message: >-                        |
      |     - address: new-<run>@example.com |         Invalid payload. The             |
      |       user: <other>                  |         "user" of a nested               |
      |                                      |         address is the account           |
      |                                      |         holding it, not                  |
      |                                      |         "<other>".                       |
      | method: PATCH                        | code: 400                                |+
      | path: /users/<own>                   | body:                                    |
      | payload:                             |   errors:                                |
      |   emails:                            |     - message: >-                        |
      |     - id: <work>                     |         Invalid payload. The             |
      |       identities:                    |         identity "<google>" is           |
      |         - id: <google>               |         sent twice with two              |
      |           scope: openid              |         "scope" values.                  |
      |     - <spare>                        |                                          |
      |   identities:                        |                                          |
      |     - id: <google>                   |                                          |
      |       scope: email                   |                                          |
      | method: PATCH                        | code: 400                                |+
      | path: /users/<own>                   | body:                                    |
      | payload:                             |   errors:                                |
      |   emails:                            |     - message: >-                        |
      |     - id: <work>                     |         Invalid payload. The             |
      |       identities:                    |         identity "two-<run>"             |
      |         - <google>                   |         is sent twice with two           |
      |         - kind: github               |         "email" values.                  |
      |           value: two-<run>           |                                          |
      |     - <spare>                        |                                          |
      |   identities:                        |                                          |
      |     - <google>                       |                                          |
      |     - kind: github                   |                                          |
      |       value: two-<run>               |                                          |
      |       email: <spare>                 |                                          |
      | method: PATCH                        | code: 400                                |+
      | path: /users/<own>                   | body:                                    |
      | payload:                             |   errors:                                |
      |   emails:                            |     - message: >-                        |
      |     update:                          |         Invalid payload. You             |
      |       - id: <work>                   |         can't change the                 |
      |         identities: []               |         "email" value                    |
      |                                      |         manually.                        |
      | method: PATCH                        | code: 400                                |+
      | path: /users/<own>                   | body:                                    |
      | payload:                             |   errors:                                |
      |   emails:                            |     - message: >-                        |
      |     delete:                          |         Invalid payload. The             |
      |       - <spare>                      |         identity "two-<run>"             |
      |   identities:                        |         points at the address            |
      |     create:                          |         "<spare>", which the             |
      |       - kind: github                 |         payload removes.                 |
      |         value: two-<run>             |                                          |
      |         email: <spare>               |                                          |
      | method: PATCH                        | code: 400                                |+
      | path: /users/<own>                   | body:                                    |
      | payload:                             |   errors:                                |
      |   emails:                            |     - message: >-                        |
      |     delete:                          |         Invalid payload. The             |
      |       - <spare>                      |         identity "mail-link"             |
      |   identities:                        |         points at the address            |
      |     create:                          |         "<spare>", which the             |
      |       - kind: mail-link              |         payload removes.                 |
      |         email: <spare>               |                                          |
      | method: GET                          | code: 200                                |+
      | path: /users/<own>                   | body:                                    |
      | query:                               |   data:                                  |
      |   fields:                            |     emails:                              |
      |     - emails.address                 |       - address: work-<run>@example.com  |
      |     - identities.value               |       - address: spare-<run>@example.com |
      |     - identities.email               |     identities:                          |
      |   deep:                              |       - value: g-<run>                   |
      |     emails:                          |         email: <work>                    |
      |       _sort: -contact                |                                          |

  Scenario: a list of addresses removes the one it leaves out
    Given the rows of directus_users:
      | id    |
      | <own> |
    And the rows of directus_user_emails:
      | id      | user  | address                 | contact |
      | <work>  | <own> | in-<run>@example.com    | true    |
      | <spare> | <own> | spare-<run>@example.com | false   |
    Then these requests get these responses:
      | request                               | response                                |
      | method: PATCH                         | code: 200                               |+
      | path: /users/<own>                    | body:                                   |
      | query:                                |   data:                                 |
      |   fields:                             |     contact_email: in-<run>@example.com |
      |     - contact_email                   |     emails:                             |
      |     - emails.address                  |       - address: in-<run>@example.com   |
      |   deep:                               |       - address: home-<run>@example.com |
      |     emails:                           |                                         |
      |       _sort: -contact                 |                                         |
      | payload:                              |                                         |
      |   contact_email: in-<run>@example.com |                                         |
      |   emails:                             |                                         |
      |     - id: <work>                      |                                         |
      |       contact: true                   |                                         |
      |     - address: home-<run>@example.com |                                         |

  Scenario: an account without address takes its empty contact address back
    Given the rows of directus_users:
      | id    |
      | <own> |
    And the rows of directus_user_identities:
      | id       | user  | kind   | value   |
      | <github> | <own> | github | o-<run> |
    Then these requests get these responses:
      | request                                | response                               |
      | method: PATCH                          | code: 200                              |+
      | path: /users/<own>                     | body:                                  |
      | query:                                 |   data:                                |
      |   fields:                              |     contact_email: null                |
      |     - contact_email                    |     primary_identifier: github:o-<run> |
      |     - primary_identifier               |                                        |
      | payload:                               |                                        |
      |   contact_email: null                  |                                        |
      |   primary_identifier: github:o-<run>   |                                        |
      | method: PATCH                          | code: 400                              |+
      | path: /users/<own>                     | body:                                  |
      | payload:                               |   errors:                              |
      |   contact_email: own-<run>@example.com |     - message: >-                      |
      |                                        |         Invalid payload.               |
      |                                        |         "contact_email" of             |
      |                                        |         "directus_users" is            |
      |                                        |         computed from the              |
      |                                        |         addresses and the              |
      |                                        |         identities: write              |
      |                                        |         those instead.                 |

  Scenario: rows sent in no shape a relation takes are refused
    Given the rows of directus_users:
      | id    |
      | <own> |
    And the rows of directus_user_emails:
      | id     | user  | address                | contact |
      | <work> | <own> | work-<run>@example.com | true    |
    Then these requests get these responses:
      | request                              | response                                |
      | method: PATCH                        | code: 400                               |+
      | path: /users/<own>                   | body:                                   |
      | payload:                             |   errors:                               |
      |   emails: work-<run>@example.com     |     - message: >-                       |
      |                                      |         Invalid payload.                |
      |                                      |         Invalid one-to-many             |
      |                                      |         update structure:               |
      |                                      |         "value" must be of              |
      |                                      |         type object.                    |
      | method: PATCH                        | code: 400                               |+
      | path: /users/<own>                   | body:                                   |
      | payload:                             |   errors:                               |
      |   emails:                            |     - message: >-                       |
      |     - [work-<run>@example.com]       |         Invalid payload. A new          |
      |                                      |         address takes no "0".           |
      | method: PATCH                        | code: 400                               |+
      | path: /users/<own>                   | body:                                   |
      | payload:                             |   errors:                               |
      |   emails:                            |     - message: >-                       |
      |     create:                          |         Invalid payload.                |
      |       address: new-<run>@example.com |         Invalid one-to-many             |
      |                                      |         update structure:               |
      |                                      |         "create" must be an             |
      |                                      |         array.                          |
      | method: PATCH                        | code: 400                               |+
      | path: /users/not-a-user              | body:                                   |
      | payload:                             |   errors:                               |
      |   emails:                            |     - message: >-                       |
      |     - address: new-<run>@example.com |         Invalid payload.                |
      |                                      |         Primary key of                  |
      |                                      |         directus_users must be          |
      |                                      |         a uuid instead of               |
      |                                      |         "not-a-user".                   |
      | method: GET                          | code: 200                               |+
      | path: /users/<own>                   | body:                                   |
      | query:                               |   data:                                 |
      |   fields: emails.address             |     emails:                             |
      |                                      |       - address: work-<run>@example.com |

  Scenario: an identity sent as it is stored is accepted, changed it is refused
    Given the rows of directus_users:
      | id    |
      | <own> |
    And the rows of directus_user_emails:
      | id     | user  | address                | contact |
      | <work> | <own> | work-<run>@example.com | true    |
    And the rows of directus_user_identities:
      | id       | user  | kind   | value   | email  | scope  |
      | <google> | <own> | google | g-<run> | <work> | openid |
    Then these requests get these responses:
      | request                            | response                               |
      | method: POST                       | code: 200                              |+
      | path: /graphql/system              | body:                                  |
      | payload:                           |   data:                                |
      |   query: >-                        |     update_user_identities_item:       |
      |     mutation {                     |       scope: openid                    |
      |     update_user_identities_item(   |                                        |
      |     id: "<google:upper>", data: {  |                                        |
      |     kind: "google", scope:         |                                        |
      |     "openid" }) { scope } }        |                                        |
      | method: POST                       | code: 200                              |+
      | path: /graphql/system              | body:                                  |
      | payload:                           |   errors:                              |
      |   query: >-                        |     - message: >-                      |
      |     mutation {                     |         Invalid payload. You           |
      |     update_user_identities_item(   |         can't change the               |
      |     id: "<google>", data: { kind:  |         "scope" value                  |
      |     "google", scope: "email" }) {  |         manually.                      |
      |     scope } }                      |                                        |
      | method: POST                       | code: 200                              |+
      | path: /graphql/system              | body:                                  |
      | payload:                           |   errors:                              |
      |   query: >-                        |     - message: >-                      |
      |     mutation {                     |         Invalid payload. You           |
      |     update_user_identities_item(   |         can't change the               |
      |     id: "<nobody>", data: { scope: |         "scope" value                  |
      |     "openid" }) { scope } }        |         manually.                      |
      | method: POST                       | code: 200                              |+
      | path: /graphql/system              | body:                                  |
      | payload:                           |   errors:                              |
      |   query: >-                        |     - message: >-                      |
      |     mutation {                     |         Invalid payload.               |
      |     update_user_identities_item(   |         Primary key of                 |
      |     id: "nobody", data: { scope:   |         directus_user_identities       |
      |     "openid" }) { scope } }        |         must be a uuid instead         |
      |                                    |         of "nobody".                   |
      | method: POST                       | code: 200                              |+
      | path: /graphql/system              | body:                                  |
      | payload:                           |   data:                                |
      |   query: >-                        |     update_user_emails_item:           |
      |     mutation {                     |       address: work-<run>@example.com  |
      |     update_user_emails_item( id:   |                                        |
      |     "<work>", data: { address:     |                                        |
      |     "work-<run>@example.com",      |                                        |
      |     identities: [{ id: "<google>", |                                        |
      |     kind: "google", scope:         |                                        |
      |     "openid" }] }) { address } }   |                                        |
      | method: POST                       | code: 200                              |+
      | path: /graphql/system              | body:                                  |
      | payload:                           |   errors:                              |
      |   query: >-                        |     - message: >-                      |
      |     mutation {                     |         Invalid payload. You           |
      |     update_user_emails_item( id:   |         can't change the               |
      |     "<work>", data: { address:     |         "identities" value             |
      |     "work-<run>@example.com",      |         manually.                      |
      |     identities: [{ id: "<google>", |                                        |
      |     scope: "email" }] }) { address |                                        |
      |     } }                            |                                        |
      | method: PATCH                      | code: 400                              |+
      | path: /users/<own>                 | body:                                  |
      | payload:                           |   errors:                              |
      |   identities:                      |     - message: >-                      |
      |     create:                        |         Invalid payload. The           |
      |       - kind: github               |         "email" of an identity         |
      |         value: o-<run>             |         is the id of an                |
      |         email:                     |         address, not                   |
      |           address: new@example.com |         {"address":"new@example.com"}. |
      | method: PATCH                      | code: 400                              |+
      | path: /users/<own>                 | body:                                  |
      | payload:                           |   errors:                              |
      |   identities:                      |     - message: >-                      |
      |     create:                        |         Invalid payload. A             |
      |       - kind: mail-link            |         mail-link identity             |
      |         email:                     |         needs the "email" it           |
      |           address: new@example.com |         proves.                        |

  Scenario: an account keeps a way to log in
    Given the rows of directus_users:
      | id    |
      | <own> |
    And the rows of directus_user_identities:
      | id       | user  | kind   | value   |
      | <github> | <own> | github | o-<run> |
    Then these requests get these responses:
      | request                              | response                         |
      | method: POST                         | code: 200                        |+
      | path: /graphql/system                | body:                            |
      | payload:                             |   errors:                        |
      |   query: >-                          |     - message: >-                |
      |     mutation {                       |         Invalid payload. The     |
      |     delete_user_identities_item(     |         identity "<github>" is   |
      |     id: "<github>") { id } }         |         the account's last way   |
      |                                      |         to log in: add an        |
      |                                      |         address first.           |
      | method: PATCH                        | code: 200                        |+
      | path: /users/<own>                   | body:                            |
      | query:                               |   data:                          |
      |   fields: emails.contact             |     emails:                      |
      | payload:                             |       - contact: true            |
      |   emails:                            |                                  |
      |     - address: own-<run>@example.com |                                  |
      | method: POST                         | code: 200                        |+
      | path: /graphql/system                | body:                            |
      | payload:                             |   data:                          |
      |   query: >-                          |     delete_user_identities_item: |
      |     mutation {                       |       id: <github>               |
      |     delete_user_identities_item(     |                                  |
      |     id: "<github>") { id } }         |                                  |

  Scenario: one row is written for several accounts at once by none of them
    Given the rows of directus_users:
      | id      |
      | <own>   |
      | <other> |
    And the rows of directus_user_emails:
      | id      | user    | address          | contact |
      | <work>  | <own>   | my-<run>@test.io | true    |
      | <their> | <other> | it-<run>@test.io | true    |
    Then these requests get these responses:
      | request                             | response                            |
      | method: PATCH                       | code: 400                           |+
      | path: /users                        | body:                               |
      | payload:                            |   errors:                           |
      |   keys:                             |     - message: >-                   |
      |     - <own>                         |         Value for field             |
      |     - <other>                       |         "address" in                |
      |   data:                             |         collection                  |
      |     emails:                         |         "directus_user_emails"      |
      |       create:                       |         has to be unique.           |
      |         - address: us-<run>@test.io |                                     |
      | method: PATCH                       | code: 403                           |+
      | path: /users                        | body:                               |
      | payload:                            |   errors:                           |
      |   keys:                             |     - message: >-                   |
      |     - <own>                         |         The address "<work>"        |
      |     - <other>                       |         isn't one of the            |
      |   data:                             |         account's                   |
      |     emails:                         |                                     |
      |       update:                       |                                     |
      |         - id: <work>                |                                     |
      |           contact: true             |                                     |
      | method: PATCH                       | code: 400                           |+
      | path: /users/<own>                  | body:                               |
      | payload:                            |   errors:                           |
      |   emails:                           |     - message: >-                   |
      |     - id: <work>                    |         Invalid payload. You        |
      |       color: blue                   |         can't change the            |
      |                                     |         "color" value               |
      |                                     |         manually.                   |
      | method: PATCH                       | code: 400                           |+
      | path: /users/<own>                  | body:                               |
      | payload:                            |   errors:                           |
      |   emails:                           |     - message: >-                   |
      |     create:                         |         Invalid payload. A new      |
      |       - address: m2-<run>@test.io   |         address takes no            |
      |         color: blue                 |         "color".                    |
      | method: GET                         | code: 200                           |+
      | path: /users                        | body:                               |
      | query:                              |   data:                             |
      |   fields: emails.address            |     - emails:                       |
      |   filter:                           |         - address: my-<run>@test.io |
      |     id:                             |     - emails:                       |
      |       _in:                          |         - address: it-<run>@test.io |
      |         - <own>                     |                                     |
      |         - <other>                   |                                     |
      |   sort: -emails.address             |                                     |

  Scenario: the addresses written together leave each account one contact
    Given the rows of directus_users:
      | id      |
      | <own>   |
      | <empty> |
    And the rows of directus_user_emails:
      | id      | user  | address               | contact |
      | <work>  | <own> | in-<run>@example.com  | true    |
      | <spare> | <own> | two-<run>@example.com | false   |
    And the rows of directus_user_identities:
      | id            | user    | kind      | value   | email   |
      | <github>      | <empty> | github    | o-<run> |         |
      | <work-proof>  | <own>   | mail-link | <work>  | <work>  |
      | <spare-proof> | <own>   | mail-link | <spare> | <spare> |
    Then these requests get these responses:
      | request                               | response                               |
      | method: PATCH                         | code: 400                              |+
      | path: /users/<own>                    | body:                                  |
      | payload:                              |   errors:                              |
      |   emails:                             |     - message: >-                      |
      |     create:                           |         "in-<run>@example.com"         |
      |       - address: IN-<run>@example.com |         is already an address of       |
      |                                       |         this account.                  |
      | method: PATCH                         | code: 400                              |+
      | path: /users/<own>                    | body:                                  |
      | payload:                              |   errors:                              |
      |   emails:                             |     - message: >-                      |
      |     create:                           |         Validation failed for          |
      |       - contact: false                |         field "address" at             |
      |                                       |         "emails". Value is             |
      |                                       |         required.                      |
      | method: PATCH                         | code: 400                              |+
      | path: /users/<empty>                  | body:                                  |
      | payload:                              |   errors:                              |
      |   emails:                             |     - message: >-                      |
      |     create:                           |         Invalid payload. An            |
      |       - address: a-<run>@example.com  |         account with several           |
      |       - address: b-<run>@example.com  |         addresses flags one of         |
      |                                       |         them "contact".                |
      | method: POST                          | code: 200                              |+
      | path: /graphql/system                 | body:                                  |
      | payload:                              |   errors:                              |
      |   query: >-                           |     - message: >-                      |
      |     mutation {                        |         Invalid payload. An            |
      |     update_user_emails_batch(         |         account flags only one         |
      |     data: [ { id: "<work>",           |         of its addresses               |
      |     contact: true }, { id:            |         "contact".                     |
      |     "<spare>", contact: true }]) {    |                                        |
      |     contact } }                       |                                        |
      | method: POST                          | code: 200                              |+
      | path: /graphql/system                 | body:                                  |
      | payload:                              |   errors:                              |
      |   query: >-                           |     - message: >-                      |
      |     mutation {                        |         Invalid payload. The           |
      |     update_user_emails_item( id:      |         address "<work>" is            |
      |     "<work>", data: { contact:        |         the account's contact          |
      |     false }) { contact } }            |         address: flag another          |
      |                                       |         one contact instead.           |
      | method: POST                          | code: 200                              |+
      | path: /graphql/system                 | body:                                  |
      | payload:                              |   errors:                              |
      |   query: >-                           |     - message: >-                      |
      |     mutation {                        |         Validation failed for          |
      |     create_user_emails_item( data:    |         field "user". Value is         |
      |     { address:                        |         required.                      |
      |     "c-<run>@example.com",            |                                        |
      |     contact: false }) { address }     |                                        |
      |     }                                 |                                        |
      | method: POST                          | code: 200                              |+
      | path: /graphql/system                 |                                        |
      | payload:                              |                                        |
      |   query: >-                           |                                        |
      |     mutation {                        |                                        |
      |     update_user_emails_batch(         |                                        |
      |     data: [ { id: "<work>",           |                                        |
      |     contact: false }, { id:           |                                        |
      |     "<spare>", contact: true }]) {    |                                        |
      |     contact } }                       |                                        |
      | method: GET                           | code: 200                              |+
      | path: /users/<own>                    | body:                                  |
      | query:                                |   data:                                |
      |   fields:                             |     emails:                            |
      |     - emails.address                  |       - address: in-<run>@example.com  |
      |     - emails.contact                  |         contact: false                 |
      |   deep:                               |       - address: two-<run>@example.com |
      |     emails:                           |         contact: true                  |
      |       _sort: address                  |                                        |

  Scenario: an identity sent as text or by its account is the stored one
    Given the rows of directus_users:
      | id    |
      | <own> |
    And the rows of directus_user_identities:
      | id       | user  | kind   | value   | user_info      |
      | <google> | <own> | google | g-<run> | {"name":"Ada"} |
    Then these requests get these responses:
      | request                              | response                       |
      | method: PATCH                        | code: 200                      |+
      | path: /users/<own>                   | body:                          |
      | query:                               |   data:                        |
      |   fields: identities.user_info       |     identities:                |
      | payload:                             |       - user_info:             |
      |   identities:                        |           name: Ada            |
      |     - id: <google>                   |                                |
      |       user:                          |                                |
      |         id: <own>                    |                                |
      |       user_info: '{ "name": "Ada" }' |                                |
      | method: PATCH                        | code: 400                      |+
      | path: /users/<own>                   | body:                          |
      | payload:                             |   errors:                      |
      |   identities:                        |     - message: >-              |
      |     - id: <google>                   |         Invalid payload. You   |
      |       user_info: Ada                 |         can't change the       |
      |                                      |         "user_info" value      |
      |                                      |         manually.              |
      | method: PATCH                        | code: 400                      |+
      | path: /users/<own>                   | body:                          |
      | payload:                             |   errors:                      |
      |   identities:                        |     - message: >-              |
      |     - id: <google>                   |         Invalid payload. You   |
      |       user:                          |         can't change the       |
      |         id: <other>                  |         "user" value manually. |

  Scenario: identities created at their own collection keep the date they hold
    Given the rows of directus_users:
      | id    |
      | <own> |
    And the rows of directus_user_emails:
      | id     | user  | address              | contact |
      | <work> | <own> | in-<run>@example.com | true    |
    Then these requests get these responses:
      | request                            | response                           |
      | method: POST                       | code: 200                          |+
      | path: /graphql/system              |                                    |
      | payload:                           |                                    |
      |   query: >-                        |                                    |
      |     mutation {                     |                                    |
      |     create_user_identities_items(  |                                    |
      |     data: [ { user: { id: "<own>"  |                                    |
      |     }, kind: "google", value:      |                                    |
      |     "g-<run>", date_created:       |                                    |
      |     "2024-03-01T10:00:00Z" }, {    |                                    |
      |     user: { id: "<own>" }, kind:   |                                    |
      |     "github", value: "o-<run>" }]) |                                    |
      |     { kind } }                     |                                    |
      | method: GET                        | code: 200                          |+
      | path: /users/<own>                 | body:                              |
      | query:                             |   data:                            |
      |   fields: identities.date_created  |     identities:                    |
      |   deep:                            |       - date_created: >-           |
      |     identities:                    |           2024-03-01T10:00:00.000Z |
      |       _filter:                     |                                    |
      |         kind: google               |                                    |

  Scenario: a user granted the identities removes no proof, nor names a row of others
    Given these requests are sent:
      | request                                    | response  |
      | method: POST                               | code: 200 |+
      | path: /policies                            |           |
      | payload:                                   |           |
      |   id: <policy>                             |           |
      |   name: rows-<run>                         |           |
      |   app_access: true                         |           |
      |   permissions:                             |           |
      |     - collection: directus_users           |           |
      |       action: create                       |           |
      |       fields: ["*"]                        |           |
      |     - collection: directus_users           |           |
      |       action: update                       |           |
      |       fields: ["*"]                        |           |
      |     - collection: directus_users           |           |
      |       action: read                         |           |
      |       fields: ["*"]                        |           |
      |     - collection: directus_user_emails     |           |
      |       action: read                         |           |
      |       fields: ["*"]                        |           |
      |     - collection: directus_user_emails     |           |
      |       action: update                       |           |
      |       fields: ["*"]                        |           |
      |     - collection: directus_user_identities |           |
      |       action: read                         |           |
      |       fields: ["*"]                        |           |
      |     - collection: directus_user_identities |           |
      |       action: delete                       |           |
      |       fields: ["*"]                        |           |
      | method: POST                               | code: 200 |+
      | path: /users                               |           |
      | payload:                                   |           |
      |   token: <staff-token>                     |           |
      |   emails:                                  |           |
      |     - address: staff-<run>@example.com     |           |
      |   policies:                                |           |
      |     - policy: <policy>                     |           |
    And the rows of directus_users:
      | id    |
      | <own> |
    And the rows of directus_user_emails:
      | id      | user  | address               | contact |
      | <work>  | <own> | in-<run>@example.com  | true    |
      | <spare> | <own> | two-<run>@example.com | false   |
    And the rows of directus_user_identities:
      | id       | user  | kind      | value   | email  |
      | <proof>  | <own> | mail-link | <work>  | <work> |
      | <google> | <own> | google    | g-<run> | <work> |
      | <github> | <own> | github    | o-<run> | <work> |
    Then these requests get these responses:
      | request                                     | response                          |
      | as: <staff-token>                           | code: 200                         |+
      | method: POST                                | body:                             |
      | path: /graphql/system                       |   errors:                         |
      | payload:                                    |     - message: >-                 |
      |   query: >-                                 |         Invalid payload. The      |
      |     mutation {                              |         identity "<proof>"        |
      |     delete_user_identities_item(            |         proves an address:        |
      |     id: "<proof>") { id } }                 |         remove the address        |
      |                                             |         instead.                  |
      | as: <staff-token>                           | code: 400                         |+
      | method: PATCH                               | body:                             |
      | path: /users/<own>                          |   errors:                         |
      | payload:                                    |     - message: >-                 |
      |   emails:                                   |         Invalid payload. The      |
      |     - <spare>                               |         address "<work>" is       |
      |     - id: <work>                            |         the account's contact     |
      |       contact: false                        |         address: flag another     |
      |                                             |         one contact instead.      |
      | as: <staff-token>                           | code: 400                         |+
      | method: POST                                | body:                             |
      | path: /users                                |   errors:                         |
      | payload:                                    |     - message: >-                 |
      |   emails:                                   |         Invalid payload. A new    |
      |     - <work>                                |         account can't name the    |
      |                                             |         address "<work>" by       |
      |                                             |         its id.                   |
      | as: <staff-token>                           | code: 403                         |+
      | method: POST                                | body:                             |
      | path: /users/<own>/emails                   |   errors:                         |
      | payload:                                    |     - message: >-                 |
      |   address: new-<run>@example.com            |         You don't have            |
      |                                             |         permission to access      |
      |                                             |         this.                     |
      | method: POST                                | code: 200                         |+
      | path: /graphql/system                       | body:                             |
      | payload:                                    |   data:                           |
      |   query: >-                                 |     delete_user_identities_items: |
      |     mutation {                              |       ids:                        |
      |     delete_user_identities_items(           |         - <google>                |
      |     ids: [ "<google>",                      |         - <github>                |
      |     "<github>"]) { ids } }                  |                                   |
      | as: public                                  | code: 401                         |+
      | method: GET                                 |                                   |
      | path: /users/me/email-providers             |                                   |
      | query:                                      |                                   |
      |   address: in-<run>@example.com             |                                   |
      | as: public                                  | code: 401                         |+
      | method: POST                                |                                   |
      | path: /users/me/emails/take-back-unverified |                                   |
      | payload:                                    |                                   |
      |   proof: any                                |                                   |
      | as: <staff-token>                           | code: 403                         |+
      | method: PATCH                               |                                   |
      | path: /users/me/emails/<work>               |                                   |
      | as: <staff-token>                           | code: 400                         |+
      | method: POST                                | body:                             |
      | path: /users/me/emails                      |   errors:                         |
      |                                             |     - message: >-                 |
      |                                             |         Invalid payload.          |
      |                                             |         "address" is required.    |

  Scenario: an account removes its own logins only, once it confirmed it is there
    Given the rows of directus_users:
      | id      | password                                      |
      | <own>   | $argon2id$v=19$m=8,p=1,t=1$c2FsdC1hZGE$SfMMLg |
      | <other> |                                               |
    And the rows of directus_user_emails:
      | id     | user  | address              | contact |
      | <work> | <own> | in-<run>@example.com | true    |
    And the rows of directus_user_identities:
      | id       | user    | kind      | value   | email  |
      | <proof>  | <own>   | mail-link | <work>  | <work> |
      | <google> | <own>   | google    | g-<run> | <work> |
      | <github> | <other> | github    | o-<run> |        |
    Then these requests get these responses:
      | request                                    | response                     |
      | as: public                                 | code: 200                    |+
      | method: POST                               |                              |
      | path: /auth/login/email                    |                              |
      | payload:                                   |                              |
      |   email: in-<run>@example.com              |                              |
      |   password: first-password                 |                              |
      |   mode: session                            |                              |
      | remember_session: ada-session              |                              |
      | as: public                                 | code: 401                    |+
      | method: DELETE                             |                              |
      | path: /users/me/identities/<google>        |                              |
      | as: <ada-session>                          | code: 403                    |+
      | method: DELETE                             | body:                        |
      | path: /users/me/identities/<google>        |   errors:                    |
      |                                            |     - message: >-            |
      |                                            |         Confirm it is you    |
      |                                            |         again first.         |
      | as: <ada-session>                          | code: 204                    |+
      | method: POST                               |                              |
      | path: /auth/reauthenticate                 |                              |
      | payload:                                   |                              |
      |   password: first-password                 |                              |
      | as: <ada-session>                          | code: 403                    |+
      | method: DELETE                             | body:                        |
      | path: /users/me/identities/<github>        |   errors:                    |
      |                                            |     - message: >-            |
      |                                            |         The identity         |
      |                                            |         "<github>" isn't one |
      |                                            |         of the account's     |
      | as: <ada-session>                          | code: 403                    |+
      | method: DELETE                             | body:                        |
      | path: /users/me/identities/not-an-identity |   errors:                    |
      |                                            |     - message: >-            |
      |                                            |         The identity         |
      |                                            |         "not-an-identity"    |
      |                                            |         isn't one of the     |
      |                                            |         account's            |
      | as: <ada-session>                          | code: 204                    |+
      | method: DELETE                             |                              |
      | path: /users/me/identities/<google>        |                              |
      | method: GET                                | code: 200                    |+
      | path: /users/<own>                         | body:                        |
      | query:                                     |   data:                      |
      |   fields: identities.kind                  |     identities:              |
      |                                            |       - kind: mail-link      |
