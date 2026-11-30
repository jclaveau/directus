Feature: Comments are written one at a time or in batches, and notify who they mention

  - A request authenticates as the admin, or with the token its `as` cell
    holds. `<run>` stands for a value unique to the scenario, and any other
    `<name>` for a uuid of its own, or for the key a `remember: name` row
    stored, and `<name:upper>` for that value in upper case. A response cell
    states the keys it checks.
  - Mentioned users take no email notifications, so no mail is attempted.

  Scenario: a comment is posted, edited one by one and in batches, deleted
    Given these requests are sent:
      | request                             | response  |
      | method: POST                        | code: 200 |+
      | path: /items/test_singular_comments |           |
      | payload:                            |           |
      |   name: edited-<run>                |           |
      | remember: entry                     |           |
    Then these requests get these responses:
      | request                              | response                               |
      | method: POST                         | code: 200                              |+
      | path: /comments                      | body:                                  |
      | query:                               |   data:                                |
      |   fields: id,collection,item,comment |     id: <remark>                       |
      | payload:                             |     collection: test_singular_comments |
      |   id: <remark>                       |     item: '<entry>'                    |
      |   collection: test_singular_comments |     comment: posted-<run>              |
      |   item: '<entry>'                    |                                        |
      |   comment: posted-<run>              |                                        |
      | method: PATCH                        | code: 200                              |+
      | path: /comments/<remark>             | body:                                  |
      | query:                               |   data:                                |
      |   fields: comment                    |     comment: one-<run>                 |
      | payload:                             |                                        |
      |   comment: one-<run>                 |                                        |
      | method: PATCH                        | code: 200                              |+
      | path: /comments                      | body:                                  |
      | query:                               |   data:                                |
      |   fields: comment                    |     - comment: batch-<run>             |
      | payload:                             |                                        |
      |   - id: <remark>                     |                                        |
      |     comment: batch-<run>             |                                        |
      | method: PATCH                        | code: 200                              |+
      | path: /comments                      | body:                                  |
      | query:                               |   data:                                |
      |   fields: comment                    |     - comment: queried-<run>           |
      | payload:                             |                                        |
      |   query:                             |                                        |
      |     filter:                          |                                        |
      |       comment:                       |                                        |
      |         _eq: batch-<run>             |                                        |
      |   data:                              |                                        |
      |     comment: queried-<run>           |                                        |
      | method: DELETE                       | code: 204                              |+
      | path: /comments/<remark>             |                                        |
      | method: GET                          | code: 200                              |+
      | path: /comments                      | body:                                  |
      | query:                               |   data: []                             |
      |   fields: id                         |                                        |
      |   filter[id][_eq]: <remark>          |                                        |
    And on postgres the requests ran these statements:
      | request | table              | select | insert | update | delete |
      | 1       | directus_activity  | 0      | 1      | 0      | 0      |
      | 1       | directus_comments  | 1      | 1      | 0      | 0      |
      | 1       | directus_revisions | 0      | 1      | 0      | 0      |
      | 1       | directus_users     | 1      | 0      | 0      | 0      |
      | 2       | directus_activity  | 0      | 1      | 0      | 0      |
      | 2       | directus_comments  | 2      | 0      | 1      | 0      |
      | 2       | directus_revisions | 0      | 1      | 0      | 0      |
      | 2       | directus_users     | 1      | 0      | 0      | 0      |
      | 3       | directus_activity  | 0      | 1      | 0      | 0      |
      | 3       | directus_comments  | 2      | 0      | 1      | 0      |
      | 3       | directus_revisions | 0      | 1      | 0      | 0      |
      | 3       | directus_users     | 1      | 0      | 0      | 0      |
      | 4       | directus_activity  | 0      | 1      | 0      | 0      |
      | 4       | directus_comments  | 3      | 0      | 1      | 0      |
      | 4       | directus_revisions | 0      | 1      | 0      | 0      |
      | 4       | directus_users     | 1      | 0      | 0      | 0      |
      | 5       | directus_activity  | 0      | 1      | 0      | 0      |
      | 5       | directus_comments  | 0      | 0      | 0      | 1      |
      | 5       | directus_users     | 1      | 0      | 0      | 0      |

  Scenario: a comment notifies the user it mentions who may read its item
    Given these requests are sent:
      | request                                  | response  |
      | method: POST                             | code: 200 |+
      | path: /items/test_singular_comments      |           |
      | payload:                                 |           |
      |   name: mentioned-<run>                  |           |
      | remember: entry                          |           |
      | method: POST                             | code: 200 |+
      | path: /policies                          |           |
      | payload:                                 |           |
      |   id: <reader-policy>                    |           |
      |   name: reader-<run>                     |           |
      |   app_access: true                       |           |
      |   admin_access: false                    |           |
      |   permissions:                           |           |
      |     - collection: test_singular_comments |           |
      |       action: read                       |           |
      |       fields:                            |           |
      |         - '*'                            |           |
      | method: POST                             | code: 200 |+
      | path: /users                             |           |
      | payload:                                 |           |
      |   id: <reader>                           |           |
      |   password: user-password                |           |
      |   identities:                            |           |
      |     - kind: password                     |           |
      |       value: reader-<run>@example.com    |           |
      |   email_notifications: false             |           |
      |   policies:                              |           |
      |     - policy: <reader-policy>            |           |
    Then these requests get these responses:
      | request                              | response                                 |
      | method: POST                         | code: 200                                |+
      | path: /comments                      |                                          |
      | payload:                             |                                          |
      |   collection: test_singular_comments |                                          |
      |   item: '<entry>'                    |                                          |
      |   comment: '@<reader> please look'   |                                          |
      | method: GET                          | code: 200                                |+
      | path: /notifications                 | body:                                    |
      | query:                               |   data:                                  |
      |   fields: subject,collection,item    |     - subject: >-                        |
      |   filter[recipient][_eq]: <reader>   |         You were mentioned in            |
      |                                      |         test_singular_comments           |
      |                                      |       collection: test_singular_comments |
      |                                      |       item: '<entry>'                    |
    And on postgres the requests ran these statements:
      | request | table                    | select | insert | update | delete | with |
      | 1       | directus_access          | 5      | 0      | 0      | 0      | 0    |
      | 1       | directus_activity        | 0      | 1      | 0      | 0      | 0    |
      | 1       | directus_collections     | 1      | 0      | 0      | 0      | 0    |
      | 1       | directus_comments        | 1      | 1      | 0      | 0      | 0    |
      | 1       | directus_fields          | 1      | 0      | 0      | 0      | 0    |
      | 1       | directus_notifications   | 0      | 1      | 0      | 0      | 0    |
      | 1       | directus_permissions     | 5      | 0      | 0      | 0      | 0    |
      | 1       | directus_policies        | 1      | 0      | 0      | 0      | 0    |
      | 1       | directus_relations       | 1      | 0      | 0      | 0      | 0    |
      | 1       | directus_revisions       | 0      | 1      | 0      | 0      | 0    |
      | 1       | directus_roles           | 2      | 0      | 0      | 0      | 0    |
      | 1       | directus_user_identities | 4      | 0      | 0      | 0      | 0    |
      | 1       | directus_users           | 6      | 0      | 0      | 0      | 0    |
      | 1       | geometry_columns         | 0      | 0      | 0      | 0      | 1    |
      | 1       | information_schema       | 1      | 0      | 0      | 0      | 0    |
      | 1       | pg_constraint            | 1      | 0      | 0      | 0      | 0    |
      | 1       | pg_index                 | 2      | 0      | 0      | 0      | 0    |
      | 1       | pg_proc                  | 1      | 0      | 0      | 0      | 0    |
      | 1       | test_singular_comments   | 1      | 0      | 0      | 0      | 0    |

  Scenario: a comment notifies a user once, whatever case spells the mention
    Given these requests are sent:
      | request                                  | response  |
      | method: POST                             | code: 200 |+
      | path: /items/test_singular_comments      |           |
      | payload:                                 |           |
      |   name: two-spellings-<run>              |           |
      | remember: entry                          |           |
      | method: POST                             | code: 200 |+
      | path: /policies                          |           |
      | payload:                                 |           |
      |   id: <reader-policy>                    |           |
      |   name: reader-<run>                     |           |
      |   app_access: true                       |           |
      |   admin_access: false                    |           |
      |   permissions:                           |           |
      |     - collection: test_singular_comments |           |
      |       action: read                       |           |
      |       fields:                            |           |
      |         - '*'                            |           |
      | method: POST                             | code: 200 |+
      | path: /users                             |           |
      | payload:                                 |           |
      |   id: <reader>                           |           |
      |   password: user-password                |           |
      |   identities:                            |           |
      |     - kind: password                     |           |
      |       value: reader-<run>@example.com    |           |
      |   email_notifications: false             |           |
      |   policies:                              |           |
      |     - policy: <reader-policy>            |           |
    Then these requests get these responses:
      | request                                | response              |
      | method: POST                           | code: 200             |+
      | path: /comments                        |                       |
      | payload:                               |                       |
      |   collection: test_singular_comments   |                       |
      |   item: '<entry>'                      |                       |
      |   comment: '@<reader> @<reader:upper>' |                       |
      | method: GET                            | code: 200             |+
      | path: /notifications                   | body:                 |
      | query:                                 |   data:               |
      |   fields: item                         |     - item: '<entry>' |
      |   filter[recipient][_eq]: <reader>     |                       |
      |   filter[item][_eq]: <entry>           |                       |
    And on postgres the requests ran these statements:
      | request | table                    | select | insert | update | delete | with |
      | 1       | directus_access          | 5      | 0      | 0      | 0      | 0    |
      | 1       | directus_activity        | 0      | 1      | 0      | 0      | 0    |
      | 1       | directus_collections     | 1      | 0      | 0      | 0      | 0    |
      | 1       | directus_comments        | 1      | 1      | 0      | 0      | 0    |
      | 1       | directus_fields          | 1      | 0      | 0      | 0      | 0    |
      | 1       | directus_notifications   | 0      | 1      | 0      | 0      | 0    |
      | 1       | directus_permissions     | 5      | 0      | 0      | 0      | 0    |
      | 1       | directus_policies        | 1      | 0      | 0      | 0      | 0    |
      | 1       | directus_relations       | 1      | 0      | 0      | 0      | 0    |
      | 1       | directus_revisions       | 0      | 1      | 0      | 0      | 0    |
      | 1       | directus_roles           | 2      | 0      | 0      | 0      | 0    |
      | 1       | directus_user_identities | 4      | 0      | 0      | 0      | 0    |
      | 1       | directus_users           | 6      | 0      | 0      | 0      | 0    |
      | 1       | geometry_columns         | 0      | 0      | 0      | 0      | 1    |
      | 1       | information_schema       | 1      | 0      | 0      | 0      | 0    |
      | 1       | pg_constraint            | 1      | 0      | 0      | 0      | 0    |
      | 1       | pg_index                 | 2      | 0      | 0      | 0      | 0    |
      | 1       | pg_proc                  | 1      | 0      | 0      | 0      | 0    |
      | 1       | test_singular_comments   | 1      | 0      | 0      | 0      | 0    |

  Scenario: a comment notifies the user it mentions who cannot read users
    Given these requests are sent:
      | request                                  | response  |
      | method: POST                             | code: 200 |+
      | path: /items/test_singular_comments      |           |
      | payload:                                 |           |
      |   name: unread-users-<run>               |           |
      | remember: entry                          |           |
      | method: POST                             | code: 200 |+
      | path: /policies                          |           |
      | payload:                                 |           |
      |   id: <author-policy>                    |           |
      |   name: author-<run>                     |           |
      |   app_access: false                      |           |
      |   admin_access: false                    |           |
      |   permissions:                           |           |
      |     - collection: test_singular_comments |           |
      |       action: read                       |           |
      |       fields:                            |           |
      |         - '*'                            |           |
      |     - collection: directus_comments      |           |
      |       action: create                     |           |
      |       fields:                            |           |
      |         - '*'                            |           |
      |     - collection: directus_comments      |           |
      |       action: read                       |           |
      |       fields:                            |           |
      |         - '*'                            |           |
      |     - collection: directus_users         |           |
      |       action: read                       |           |
      |       fields:                            |           |
      |         - '*'                            |           |
      | method: POST                             | code: 200 |+
      | path: /users                             |           |
      | payload:                                 |           |
      |   password: user-password                |           |
      |   identities:                            |           |
      |     - kind: password                     |           |
      |       value: author-<run>@example.com    |           |
      |   token: <author-token>                  |           |
      |   policies:                              |           |
      |     - policy: <author-policy>            |           |
      | method: POST                             | code: 200 |+
      | path: /policies                          |           |
      | payload:                                 |           |
      |   id: <reader-policy>                    |           |
      |   name: reader-<run>                     |           |
      |   app_access: false                      |           |
      |   admin_access: false                    |           |
      |   permissions:                           |           |
      |     - collection: test_singular_comments |           |
      |       action: read                       |           |
      |       fields:                            |           |
      |         - '*'                            |           |
      | method: POST                             | code: 200 |+
      | path: /users                             |           |
      | payload:                                 |           |
      |   id: <reader>                           |           |
      |   password: user-password                |           |
      |   identities:                            |           |
      |     - kind: password                     |           |
      |       value: reader-<run>@example.com    |           |
      |   email_notifications: false             |           |
      |   policies:                              |           |
      |     - policy: <reader-policy>            |           |
    Then these requests get these responses:
      | request                              | response                                 |
      | as: <author-token>                   | code: 200                                |+
      | method: POST                         |                                          |
      | path: /comments                      |                                          |
      | payload:                             |                                          |
      |   collection: test_singular_comments |                                          |
      |   item: '<entry>'                    |                                          |
      |   comment: '@<reader> please look'   |                                          |
      | method: GET                          | code: 200                                |+
      | path: /notifications                 | body:                                    |
      | query:                               |   data:                                  |
      |   fields: subject,collection,item    |     - subject: >-                        |
      |   filter[recipient][_eq]: <reader>   |         You were mentioned in            |
      |                                      |         test_singular_comments           |
      |                                      |       collection: test_singular_comments |
      |                                      |       item: '<entry>'                    |
    And on postgres the requests ran these statements:
      | request | table                    | select | insert | update | delete | with |
      | 1       | directus_access          | 6      | 0      | 0      | 0      | 0    |
      | 1       | directus_activity        | 0      | 1      | 0      | 0      | 0    |
      | 1       | directus_collections     | 1      | 0      | 0      | 0      | 0    |
      | 1       | directus_comments        | 1      | 1      | 0      | 0      | 0    |
      | 1       | directus_fields          | 1      | 0      | 0      | 0      | 0    |
      | 1       | directus_notifications   | 0      | 1      | 0      | 0      | 0    |
      | 1       | directus_permissions     | 8      | 0      | 0      | 0      | 0    |
      | 1       | directus_policies        | 2      | 0      | 0      | 0      | 0    |
      | 1       | directus_relations       | 1      | 0      | 0      | 0      | 0    |
      | 1       | directus_revisions       | 0      | 1      | 0      | 0      | 0    |
      | 1       | directus_roles           | 1      | 0      | 0      | 0      | 0    |
      | 1       | directus_user_identities | 3      | 0      | 0      | 0      | 0    |
      | 1       | directus_users           | 5      | 0      | 0      | 0      | 0    |
      | 1       | geometry_columns         | 0      | 0      | 0      | 0      | 1    |
      | 1       | information_schema       | 1      | 0      | 0      | 0      | 0    |
      | 1       | pg_constraint            | 1      | 0      | 0      | 0      | 0    |
      | 1       | pg_index                 | 2      | 0      | 0      | 0      | 0    |
      | 1       | pg_proc                  | 1      | 0      | 0      | 0      | 0    |
      | 1       | test_singular_comments   | 2      | 0      | 0      | 0      | 0    |

  Scenario: a comment does not notify a user its author cannot read
    Given these requests are sent:
      | request                                  | response  |
      | method: POST                             | code: 200 |+
      | path: /items/test_singular_comments      |           |
      | payload:                                 |           |
      |   name: unread-mention-<run>             |           |
      | remember: entry                          |           |
      | method: POST                             | code: 200 |+
      | path: /policies                          |           |
      | payload:                                 |           |
      |   id: <author-policy>                    |           |
      |   name: author-<run>                     |           |
      |   app_access: false                      |           |
      |   admin_access: false                    |           |
      |   permissions:                           |           |
      |     - collection: test_singular_comments |           |
      |       action: read                       |           |
      |       fields:                            |           |
      |         - '*'                            |           |
      |     - collection: directus_comments      |           |
      |       action: create                     |           |
      |       fields:                            |           |
      |         - '*'                            |           |
      |     - collection: directus_comments      |           |
      |       action: read                       |           |
      |       fields:                            |           |
      |         - '*'                            |           |
      | method: POST                             | code: 200 |+
      | path: /users                             |           |
      | payload:                                 |           |
      |   password: user-password                |           |
      |   identities:                            |           |
      |     - kind: password                     |           |
      |       value: author-<run>@example.com    |           |
      |   token: <author-token>                  |           |
      |   policies:                              |           |
      |     - policy: <author-policy>            |           |
      | method: POST                             | code: 200 |+
      | path: /policies                          |           |
      | payload:                                 |           |
      |   id: <reader-policy>                    |           |
      |   name: reader-<run>                     |           |
      |   app_access: true                       |           |
      |   admin_access: false                    |           |
      |   permissions:                           |           |
      |     - collection: test_singular_comments |           |
      |       action: read                       |           |
      |       fields:                            |           |
      |         - '*'                            |           |
      | method: POST                             | code: 200 |+
      | path: /users                             |           |
      | payload:                                 |           |
      |   id: <reader>                           |           |
      |   password: user-password                |           |
      |   identities:                            |           |
      |     - kind: password                     |           |
      |       value: reader-<run>@example.com    |           |
      |   email_notifications: false             |           |
      |   policies:                              |           |
      |     - policy: <reader-policy>            |           |
    Then these requests get these responses:
      | request                              | response   |
      | as: <author-token>                   | code: 200  |+
      | method: POST                         |            |
      | path: /comments                      |            |
      | payload:                             |            |
      |   collection: test_singular_comments |            |
      |   item: '<entry>'                    |            |
      |   comment: '@<reader> please look'   |            |
      | method: GET                          | code: 200  |+
      | path: /notifications                 | body:      |
      | query:                               |   data: [] |
      |   fields: id                         |            |
      |   filter[recipient][_eq]: <reader>   |            |
    And on postgres the requests ran these statements:
      | request | table                    | select | insert | update | delete | with |
      | 1       | directus_access          | 3      | 0      | 0      | 0      | 0    |
      | 1       | directus_activity        | 0      | 1      | 0      | 0      | 0    |
      | 1       | directus_collections     | 1      | 0      | 0      | 0      | 0    |
      | 1       | directus_comments        | 1      | 1      | 0      | 0      | 0    |
      | 1       | directus_fields          | 1      | 0      | 0      | 0      | 0    |
      | 1       | directus_permissions     | 5      | 0      | 0      | 0      | 0    |
      | 1       | directus_policies        | 1      | 0      | 0      | 0      | 0    |
      | 1       | directus_relations       | 1      | 0      | 0      | 0      | 0    |
      | 1       | directus_revisions       | 0      | 1      | 0      | 0      | 0    |
      | 1       | directus_user_identities | 1      | 0      | 0      | 0      | 0    |
      | 1       | directus_users           | 2      | 0      | 0      | 0      | 0    |
      | 1       | geometry_columns         | 0      | 0      | 0      | 0      | 1    |
      | 1       | information_schema       | 1      | 0      | 0      | 0      | 0    |
      | 1       | pg_constraint            | 1      | 0      | 0      | 0      | 0    |
      | 1       | pg_index                 | 2      | 0      | 0      | 0      | 0    |
      | 1       | pg_proc                  | 1      | 0      | 0      | 0      | 0    |
      | 1       | test_singular_comments   | 1      | 0      | 0      | 0      | 0    |

  Scenario: an admin's comment mentioning a missing user is not written
    Given these requests are sent:
      | request                             | response  |
      | method: POST                        | code: 200 |+
      | path: /items/test_singular_comments |           |
      | payload:                            |           |
      |   name: missing-mention-<run>       |           |
      | remember: entry                     |           |
    Then these requests get these responses:
      | request                              | response                    |
      | method: POST                         | code: 404                   |+
      | path: /comments                      | body:                       |
      | payload:                             |   errors:                   |
      |   collection: test_singular_comments |     - message: >-           |
      |   item: '<entry>'                    |         Item "<ghost>"      |
      |   comment: '@<ghost> please look'    |         doesn't exist in    |
      |                                      |         collection          |
      |                                      |         "directus_users".   |
      | method: GET                          | code: 200                   |+
      | path: /comments                      | body:                       |
      | query:                               |   data: []                  |
      |   fields: id                         |                             |
      |   filter[item][_eq]: <entry>         |                             |
      | method: GET                          | code: 200                   |+
      | path: /notifications                 | body:                       |
      | query:                               |   data: []                  |
      |   fields: id                         |                             |
      |   filter[recipient][_eq]: <ghost>    |                             |
    And on postgres the requests ran these statements:
      | request | table          | select | insert | update | delete |
      | 1       | directus_users | 2      | 0      | 0      | 0      |

  Scenario: a comment notifies a mentioned user who reads through a parent role
    Given these requests are sent:
      | request                                    | response  |
      | method: POST                               | code: 200 |+
      | path: /items/test_singular_comments        |           |
      | payload:                                   |           |
      |   name: role-mentioned-<run>               |           |
      | remember: entry                            |           |
      | method: POST                               | code: 200 |+
      | path: /policies                            |           |
      | payload:                                   |           |
      |   id: <reader-policy>                      |           |
      |   name: reader-<run>                       |           |
      |   app_access: true                         |           |
      |   admin_access: false                      |           |
      |   permissions:                             |           |
      |     - collection: test_singular_comments   |           |
      |       action: read                         |           |
      |       fields:                              |           |
      |         - '*'                              |           |
      | method: POST                               | code: 200 |+
      | path: /roles                               |           |
      | payload:                                   |           |
      |   id: <parent-role>                        |           |
      |   name: parent-<run>                       |           |
      |   policies:                                |           |
      |     - policy: <reader-policy>              |           |
      | method: POST                               | code: 200 |+
      | path: /roles                               |           |
      | payload:                                   |           |
      |   id: <child-role>                         |           |
      |   name: child-<run>                        |           |
      |   parent: <parent-role>                    |           |
      | method: POST                               | code: 200 |+
      | path: /users                               |           |
      | payload:                                   |           |
      |   id: <reader>                             |           |
      |   password: user-password                  |           |
      |   identities:                              |           |
      |     - kind: password                       |           |
      |       value: role-reader-<run>@example.com |           |
      |   email_notifications: false               |           |
      |   role: <child-role>                       |           |
    Then these requests get these responses:
      | request                              | response                                 |
      | method: POST                         | code: 200                                |+
      | path: /comments                      |                                          |
      | payload:                             |                                          |
      |   collection: test_singular_comments |                                          |
      |   item: '<entry>'                    |                                          |
      |   comment: '@<reader> please look'   |                                          |
      | method: GET                          | code: 200                                |+
      | path: /notifications                 | body:                                    |
      | query:                               |   data:                                  |
      |   fields: subject,collection,item    |     - subject: >-                        |
      |   filter[recipient][_eq]: <reader>   |         You were mentioned in            |
      |                                      |         test_singular_comments           |
      |                                      |       collection: test_singular_comments |
      |                                      |       item: '<entry>'                    |
    And on postgres the requests ran these statements:
      | request | table                    | select | insert | update | delete |
      | 1       | directus_access          | 3      | 0      | 0      | 0      |
      | 1       | directus_activity        | 0      | 1      | 0      | 0      |
      | 1       | directus_comments        | 1      | 1      | 0      | 0      |
      | 1       | directus_notifications   | 0      | 1      | 0      | 0      |
      | 1       | directus_permissions     | 5      | 0      | 0      | 0      |
      | 1       | directus_policies        | 1      | 0      | 0      | 0      |
      | 1       | directus_revisions       | 0      | 1      | 0      | 0      |
      | 1       | directus_roles           | 3      | 0      | 0      | 0      |
      | 1       | directus_user_identities | 4      | 0      | 0      | 0      |
      | 1       | directus_users           | 6      | 0      | 0      | 0      |
      | 1       | test_singular_comments   | 1      | 0      | 0      | 0      |
      | 2       | directus_notifications   | 1      | 0      | 0      | 0      |
      | 2       | directus_users           | 1      | 0      | 0      | 0      |

  Scenario: a comment is read by its key and deleted in a batch
    Given these requests are sent:
      | request                              | response  |
      | method: POST                         | code: 200 |+
      | path: /items/test_singular_comments  |           |
      | payload:                             |           |
      |   name: read-<run>                   |           |
      | remember: entry                      |           |
      | method: POST                         | code: 200 |+
      | path: /comments                      |           |
      | payload:                             |           |
      |   id: <remark>                       |           |
      |   collection: test_singular_comments |           |
      |   item: '<entry>'                    |           |
      |   comment: posted-<run>              |           |
    Then these requests get these responses:
      | request                     | response                  |
      | method: GET                 | code: 200                 |+
      | path: /comments/<remark>    | body:                     |
      | query:                      |   data:                   |
      |   fields: comment,item      |     comment: posted-<run> |
      |                             |     item: '<entry>'       |
      | method: DELETE              | code: 204                 |+
      | path: /comments             |                           |
      | payload:                    |                           |
      |   - <remark>                |                           |
      | method: GET                 | code: 200                 |+
      | path: /comments             | body:                     |
      | query:                      |   data: []                |
      |   fields: id                |                           |
      |   filter[id][_eq]: <remark> |                           |
