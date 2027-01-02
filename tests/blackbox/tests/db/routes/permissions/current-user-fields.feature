Feature: A rule on a field of the current user keeps to that user's value

  - `$CURRENT_USER.<field>` stands for the field of the user who asks, in a
    permission's filter, its validation, its presets and a query's filter.
  - `$CURRENT_USER.emails.verified_address` stands for the addresses an
    identity proves, such as a mail link followed: an address the user only
    claimed gives them nothing, or claiming another's would open their rows.
  - A request authenticates as the admin, or with the token its `as` cell
    holds. `<run>` stands for a value unique to the scenario, and any other
    `<name>` for a uuid of its own. A response cell states the keys it checks.

  Scenario: each user reads the rows of their own location
    Given these requests are sent:
      | request                               | response  |
      | method: POST                          | code: 200 |+
      | path: /policies                       |           |
      | payload:                              |           |
      |   id: <reader-policy>                 |           |
      |   name: reader-<run>                  |           |
      |   app_access: false                   |           |
      |   admin_access: false                 |           |
      |   permissions:                        |           |
      |     - collection: current_user_notes  |           |
      |       action: read                    |           |
      |       fields: ['*']                   |           |
      |       permissions:                    |           |
      |         city:                         |           |
      |           _eq: $CURRENT_USER.location |           |
    And the rows of directus_users:
      | id     | token        | location    |
      | <ada>  | <ada-token>  | paris-<run> |
      | <bob>  | <bob-token>  | rome-<run>  |
      | <cleo> | <cleo-token> | null        |
    And the rows of directus_access:
      | id            | user   | policy          |
      | <ada-access>  | <ada>  | <reader-policy> |
      | <bob-access>  | <bob>  | <reader-policy> |
      | <cleo-access> | <cleo> | <reader-policy> |
    And the rows of current_user_notes:
      | label    | city        |
      | in Paris | paris-<run> |
      | in Rome  | rome-<run>  |
    Then these requests get these responses:
      | request                         | response              |
      | as: <ada-token>                 | code: 200             |+
      | method: GET                     | body:                 |
      | path: /items/current_user_notes |   data:               |
      | query:                          |     - label: in Paris |
      |   fields: label                 |                       |
      | as: <bob-token>                 | code: 200             |+
      | method: GET                     | body:                 |
      | path: /items/current_user_notes |   data:               |
      | query:                          |     - label: in Rome  |
      |   fields: label                 |                       |
      | as: <cleo-token>                | code: 200             |+
      | method: GET                     | body:                 |
      | path: /items/current_user_notes |   data: []            |
      | query:                          |                       |
      |   fields: label                 |                       |

  Scenario: a user reads the rows of the addresses they proved, no other
    Given these requests are sent:
      | request                                              | response  |
      | method: POST                                         | code: 200 |+
      | path: /policies                                      |           |
      | payload:                                             |           |
      |   id: <reader-policy>                                |           |
      |   name: reader-<run>                                 |           |
      |   app_access: false                                  |           |
      |   admin_access: false                                |           |
      |   permissions:                                       |           |
      |     - collection: current_user_notes                 |           |
      |       action: read                                   |           |
      |       fields: ['*']                                  |           |
      |       permissions:                                   |           |
      |         owner:                                       |           |
      |           _in: $CURRENT_USER.emails.verified_address |           |
    And the rows of directus_users:
      | id      | token         |
      | <ada>   | <ada-token>   |
      | <thief> | <thief-token> |
      | <cleo>  | <cleo-token>  |
    And the rows of directus_access:
      | id             | user    | policy          |
      | <ada-access>   | <ada>   | <reader-policy> |
      | <thief-access> | <thief> | <reader-policy> |
      | <cleo-access>  | <cleo>  | <reader-policy> |
    And the rows of directus_user_emails:
      | id           | user    | address               | contact |
      | <ada-home>   | <ada>   | ada-home-<run>@x.test | true    |
      | <ada-work>   | <ada>   | ada-work-<run>@x.test | false   |
      | <ada-claim>  | <ada>   | bob-<run>@x.test      | false   |
      | <thief-mail> | <thief> | eve-<run>@x.test      | true    |
    And the rows of directus_user_identities:
      | id           | user  | kind      | value      | email      |
      | <home-proof> | <ada> | mail-link | <ada-home> | <ada-home> |
      | <work-proof> | <ada> | mail-link | <ada-work> | <ada-work> |
    And the rows of current_user_notes:
      | label    | owner                 |
      | home     | ada-home-<run>@x.test |
      | work     | ada-work-<run>@x.test |
      | bob's    | bob-<run>@x.test      |
      | eve's    | eve-<run>@x.test      |
      | nobody's | null                  |
    Then these requests get these responses:
      | request                         | response          |
      | as: <ada-token>                 | code: 200         |+
      | method: GET                     | body:             |
      | path: /items/current_user_notes |   data:           |
      | query:                          |     - label: home |
      |   fields: label                 |     - label: work |
      |   sort: label                   |                   |
      | as: <thief-token>               | code: 200         |+
      | method: GET                     | body:             |
      | path: /items/current_user_notes |   data: []        |
      | query:                          |                   |
      |   fields: label                 |                   |
      | as: <cleo-token>                | code: 200         |+
      | method: GET                     | body:             |
      | path: /items/current_user_notes |   data: []        |
      | query:                          |                   |
      |   fields: label                 |                   |

  Scenario: an address opens its rows from the moment it is proved
    Given these requests are sent:
      | request                                              | response  |
      | method: POST                                         | code: 200 |+
      | path: /policies                                      |           |
      | payload:                                             |           |
      |   id: <reader-policy>                                |           |
      |   name: reader-<run>                                 |           |
      |   app_access: false                                  |           |
      |   admin_access: false                                |           |
      |   permissions:                                       |           |
      |     - collection: current_user_notes                 |           |
      |       action: read                                   |           |
      |       fields: ['*']                                  |           |
      |       permissions:                                   |           |
      |         owner:                                       |           |
      |           _in: $CURRENT_USER.emails.verified_address |           |
    And the rows of directus_users:
      | id    | token       |
      | <ada> | <ada-token> |
    And the rows of directus_access:
      | id           | user  | policy          |
      | <ada-access> | <ada> | <reader-policy> |
    And the rows of directus_user_emails:
      | id         | user  | address          | contact |
      | <ada-mail> | <ada> | ada-<run>@x.test | true    |
    And the rows of current_user_notes:
      | label | owner            |
      | ada's | ada-<run>@x.test |
    Then these requests get these responses:
      | request                         | response           |
      | as: <ada-token>                 | code: 200          |+
      | method: GET                     | body:              |
      | path: /items/current_user_notes |   data: []         |
      | query:                          |                    |
      |   fields: label                 |                    |
      | as: <ada-token>                 | code: 204          |+
      | method: POST                    |                    |
      | path: /users/emails/verify      |                    |
      | payload:                        |                    |
      |   token: !jwt                   |                    |
      |     user: <ada>                 |                    |
      |     address: ada-<run>@x.test   |                    |
      |     flow: sign-up               |                    |
      |     scope: email-verification   |                    |
      |     iat: 4102444800             |                    |
      | as: <ada-token>                 | code: 200          |+
      | method: GET                     | body:              |
      | path: /items/current_user_notes |   data:            |
      | query:                          |     - label: ada's |
      |   fields: label                 |                    |

  Scenario: a created row takes the user's own values and no one else's
    Given these requests are sent:
      | request                                              | response  |
      | method: POST                                         | code: 200 |+
      | path: /policies                                      |           |
      | payload:                                             |           |
      |   id: <writer-policy>                                |           |
      |   name: writer-<run>                                 |           |
      |   app_access: false                                  |           |
      |   admin_access: false                                |           |
      |   permissions:                                       |           |
      |     - collection: current_user_notes                 |           |
      |       action: create                                 |           |
      |       fields: ['*']                                  |           |
      |       validation:                                    |           |
      |         owner:                                       |           |
      |           _in: $CURRENT_USER.emails.verified_address |           |
      |       presets:                                       |           |
      |         city: $CURRENT_USER.location                 |           |
    And the rows of directus_users:
      | id    | token       | location    |
      | <ada> | <ada-token> | paris-<run> |
    And the rows of directus_access:
      | id           | user  | policy          |
      | <ada-access> | <ada> | <writer-policy> |
    And the rows of directus_user_emails:
      | id          | user  | address          | contact |
      | <ada-mail>  | <ada> | ada-<run>@x.test | true    |
      | <ada-claim> | <ada> | bob-<run>@x.test | false   |
    And the rows of directus_user_identities:
      | id          | user  | kind      | value      | email      |
      | <ada-proof> | <ada> | mail-link | <ada-mail> | <ada-mail> |
    Then these requests get these responses:
      | request                           | response                            |
      | as: <ada-token>                   | code: 204                           |+
      | method: POST                      |                                     |
      | path: /items/current_user_notes   |                                     |
      | payload:                          |                                     |
      |   label: mine                     |                                     |
      |   owner: ada-<run>@x.test         |                                     |
      | as: <ada-token>                   | code: 400                           |+
      | method: POST                      | body:                               |
      | path: /items/current_user_notes   |   errors:                           |
      | payload:                          |     - message: >-                   |
      |   label: not mine                 |         Validation failed for field |
      |   owner: bob-<run>@x.test         |         "owner". Value has to be    |
      |                                   |         "ada-<run>@x.test".         |
      | method: GET                       | code: 200                           |+
      | path: /items/current_user_notes   | body:                               |
      | query:                            |   data:                             |
      |   fields: label,city              |     - label: mine                   |
      |   filter[owner][_contains]: <run> |       city: paris-<run>             |

  Scenario: a query's filter takes the fields of the user who asks
    Given these requests are sent:
      | request                                    | response  |
      | method: POST                               | code: 200 |+
      | path: /policies                            |           |
      | payload:                                   |           |
      |   id: <reader-policy>                      |           |
      |   name: reader-<run>                       |           |
      |   app_access: false                        |           |
      |   admin_access: false                      |           |
      |   permissions:                             |           |
      |     - collection: current_user_notes       |           |
      |       action: read                         |           |
      |       fields: ['*']                        |           |
      | method: POST                               | code: 200 |+
      | path: /policies                            |           |
      | payload:                                   |           |
      |   id: <self-policy>                        |           |
      |   name: self-<run>                         |           |
      |   app_access: false                        |           |
      |   admin_access: false                      |           |
      |   permissions:                             |           |
      |     - collection: directus_users           |           |
      |       action: read                         |           |
      |       fields: [id, location, emails]       |           |
      |       permissions:                         |           |
      |         id:                                |           |
      |           _eq: $CURRENT_USER               |           |
      |     - collection: directus_user_emails     |           |
      |       action: read                         |           |
      |       fields: ['*']                        |           |
      |     - collection: directus_user_identities |           |
      |       action: read                         |           |
      |       fields: ['*']                        |           |
    And the rows of directus_users:
      | id    | token       | location    |
      | <ada> | <ada-token> | paris-<run> |
      | <bob> | <bob-token> | rome-<run>  |
    And the rows of directus_access:
      | id           | user  | policy          |
      | <ada-access> | <ada> | <reader-policy> |
      | <ada-self>   | <ada> | <self-policy>   |
      | <bob-access> | <bob> | <reader-policy> |
    And the rows of directus_user_emails:
      | id          | user  | address          | contact |
      | <ada-mail>  | <ada> | ada-<run>@x.test | true    |
      | <ada-claim> | <ada> | bob-<run>@x.test | false   |
    And the rows of directus_user_identities:
      | id          | user  | kind      | value      | email      |
      | <ada-proof> | <ada> | mail-link | <ada-mail> | <ada-mail> |
    And the rows of current_user_notes:
      | label | owner            | city        |
      | ada's | ada-<run>@x.test | paris-<run> |
      | bob's | bob-<run>@x.test | rome-<run>  |
    Then these requests get these responses:
      | request                                     | response                       |
      | as: <ada-token>                             | code: 200                      |+
      | method: GET                                 | body:                          |
      | path: /items/current_user_notes             |   data:                        |
      | query:                                      |     - label: ada's             |
      |   fields: label                             |                                |
      |   filter[owner][_in]: >-                    |                                |
      |     $CURRENT_USER.emails.verified_address   |                                |
      | as: <ada-token>                             | code: 200                      |+
      | method: GET                                 | body:                          |
      | path: /items/current_user_notes             |   data:                        |
      | query:                                      |     - label: ada's             |
      |   fields: label                             |                                |
      |   filter[city][_eq]: $CURRENT_USER.location |                                |
      | as: <bob-token>                             | code: 400                      |+
      | method: GET                                 | body:                          |
      | path: /items/current_user_notes             |   errors:                      |
      | query:                                      |     - message: >-              |
      |   fields: label                             |         Invalid query. Invalid |
      |   filter[city][_eq]: $CURRENT_USER.location |         filter object.         |
