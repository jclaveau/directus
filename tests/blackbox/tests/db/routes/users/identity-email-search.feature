Feature: A users search matches the email of their identities

  - `search` on the users also matches the `email` of their identities, as it
    matched the users' own `email` column before the identities held it. A
    reader matches only the identity rows whose `email` they may read.
  - A request authenticates as the admin, or with the token its `as` cell
    holds. `<run>` stands for a value unique to the scenario, and any other
    `<name>` for a uuid of its own. A response cell states the keys it checks.

  Scenario: a users search finds the users holding the identity email
    Given the rows of directus_users:
      | id    |
      | <ada> |
      | <bob> |
    And the rows of directus_user_identities:
      | id         | user  | kind   | value            | email            | primary |
      | <ada-mail> | <ada> | email  | ada-<run>@x.test | ada-<run>@x.test | true    |
      | <bob-sso>  | <bob> | github | bob-<run>        | bob-<run>@x.test | true    |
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

  Scenario: a reader who may not read the identities' email finds no user by it
    Given the rows of directus_users:
      | id    |
      | <ada> |
    And the rows of directus_user_identities:
      | id         | user  | kind  | value            | email            | primary |
      | <ada-mail> | <ada> | email | ada-<run>@x.test | ada-<run>@x.test | true    |
    And a user whose token is <reader-token> may read:
      | collection               | fields             | permissions |
      | directus_users           | '*'                | {}          |
      | directus_user_identities | kind,value,primary | {}          |
    Then these requests get these responses:
      | request                    | response    |
      | as: <reader-token>         | code: 200   |+
      | method: GET                | body:       |
      | path: /users               |   data: []  |
      | query:                     |             |
      |   fields: id               |             |
      |   search: ada-<run>@x.test |             |

  Scenario: a reader finds users by the identity rows whose email they may read
    Given the rows of directus_users:
      | id    |
      | <ada> |
      | <bob> |
    And the rows of directus_user_identities:
      | id         | user  | kind   | value            | email            | primary |
      | <ada-mail> | <ada> | email  | ada-<run>@x.test | ada-<run>@x.test | true    |
      | <bob-sso>  | <bob> | github | bob-<run>        | bob-<run>@x.test | true    |
    And a user whose token is <reader-token> may read:
      | collection               | fields | permissions        |
      | directus_users           | '*'    | {}                 |
      | directus_user_identities | '*'    | kind: {_eq: email} |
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
