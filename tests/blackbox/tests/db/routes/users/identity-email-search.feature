Feature: A users search matches the address of their emails

  - `search` on the users also matches the `address` of their emails, as it
    matched the users' own `email` column before the addresses had a table. A
    reader matches only the email rows whose `address` they may read.
  - A request authenticates as the admin, or with the token its `as` cell
    holds. `<run>` stands for a value unique to the scenario, and any other
    `<name>` for a uuid of its own. A response cell states the keys it checks.

  Scenario: a users search finds the users holding the address
    Given the rows of directus_users:
      | id    |
      | <ada> |
      | <bob> |
    And the rows of directus_user_emails:
      | id         | user  | address          | primary |
      | <ada-mail> | <ada> | ada-<run>@x.test | true    |
      | <bob-mail> | <bob> | bob-<run>@x.test | true    |
    Then these requests get these responses:
      | request                    | response        |
      | method: GET                | code: 200       |+
      | path: /users               | body:           |
      | query:                     |   data:         |
      |   fields: id               |     - id: <ada> |
      |   search: ada-<run>@x.test |                 |
      | method: GET                | code: 200       |+
      | path: /users               | body:           |
      | query:                     |   data:         |
      |   fields: id               |     - id: <bob> |
      |   search: bob-<run>@x.test |                 |

  Scenario: a reader who may not read the addresses finds no user by them
    Given the rows of directus_users:
      | id    |
      | <ada> |
    And the rows of directus_user_emails:
      | id         | user  | address          | primary |
      | <ada-mail> | <ada> | ada-<run>@x.test | true    |
    And a user whose token is <reader-token> may read:
      | collection           | fields  | permissions |
      | directus_users       | '*'     | {}          |
      | directus_user_emails | primary | {}          |
    Then these requests get these responses:
      | request                    | response    |
      | as: <reader-token>         | code: 200   |+
      | method: GET                | body:       |
      | path: /users               |   data: []  |
      | query:                     |             |
      |   fields: id               |             |
      |   search: ada-<run>@x.test |             |

  Scenario: a reader finds users by the email rows whose address they may read
    Given the rows of directus_users:
      | id    |
      | <ada> |
      | <bob> |
    And the rows of directus_user_emails:
      | id         | user  | address          | primary |
      | <ada-mail> | <ada> | ada-<run>@x.test | true    |
      | <bob-mail> | <bob> | bob-<run>@x.test | true    |
    And the rows of directus_user_identities:
      | id          | user  | kind      | value            | email      |
      | <ada-proof> | <ada> | mail-link | ada-<run>@x.test | <ada-mail> |
    And a user whose token is <reader-token> may read:
      | collection           | fields | permissions                                 |
      | directus_users       | '*'    | {}                                          |
      | directus_user_emails | '*'    | identities: {_some: {kind: {_nnull: true}}} |
    Then these requests get these responses:
      | request                    | response        |
      | as: <reader-token>         | code: 200       |+
      | method: GET                | body:           |
      | path: /users               |   data:         |
      | query:                     |     - id: <ada> |
      |   fields: id               |                 |
      |   search: ada-<run>@x.test |                 |
      | as: <reader-token>         | code: 200       |+
      | method: GET                | body:           |
      | path: /users               |   data: []      |
      | query:                     |                 |
      |   fields: id               |                 |
      |   search: bob-<run>@x.test |                 |
