Feature: A user is invited, re-invited and accepts the invitation

  - The invitation mail is sent without being awaited: `these mails were
    sent` polls the mailpit service the instances mail to.
  - `!jwt` signs its claims with the instance's secret, as Directus signs the
    token it mails.
  - A Given states the database rows a scenario starts from, written straight
    into the database. An invited user is the row `/users/invite` writes: a
    `directus_users` row with the `invited` status and its role.
  - A request authenticates as the admin. `<run>` stands for a value unique to
    the scenario, and any other `<name>` for a uuid of its own. A response
    cell states the keys it checks.

  Scenario: an invited user takes the role of their latest invitation
    Given the rows of directus_roles:
      | id            | name         |
      | <first-role>  | first-<run>  |
      | <second-role> | second-<run> |
    Then these requests get these responses:
      | request                            | response                  |
      | method: POST                       | code: 204                 |+
      | path: /users/invite                |                           |
      | payload:                           |                           |
      |   email: invited-<run>@example.com |                           |
      |   role: <first-role>               |                           |
      | method: GET                        | code: 200                 |+
      | path: /users                       | body:                     |
      | query:                             |   data:                   |
      |   fields: status,role,password     |     - status: invited     |
      |   filter[emails][address][_eq]: >- |       role: <first-role>  |
      |     invited-<run>@example.com      |       password: null      |
      | method: POST                       | code: 204                 |+
      | path: /users/invite                |                           |
      | payload:                           |                           |
      |   email: invited-<run>@example.com |                           |
      |   role: <second-role>              |                           |
      | method: GET                        | code: 200                 |+
      | path: /users                       | body:                     |
      | query:                             |   data:                   |
      |   fields: status,role              |     - status: invited     |
      |   filter[emails][address][_eq]: >- |       role: <second-role> |
      |     invited-<run>@example.com      |                           |
    And on postgres the requests ran these statements:
      | request | table                | select | insert | update | delete |
      | 1       | directus_activity    | 0      | 2      | 0      | 0      |
      | 1       | directus_revisions   | 0      | 2      | 1      | 0      |
      | 1       | directus_user_emails | 3      | 1      | 0      | 0      |
      | 1       | directus_users       | 1      | 1      | 0      | 0      |

  Scenario: an invitation mails a link to the USER_ACCEPT_INVITE_URL page
    Given the rows of directus_roles:
      | id            | name         |
      | <mailed-role> | mailed-<run> |
    Then these requests get these responses:
      | request                           | response  |
      | method: POST                      | code: 204 |+
      | path: /users/invite               |           |
      | payload:                          |           |
      |   email: mailed-<run>@example.com |           |
      |   role: <mailed-role>             |           |
    And these mails were sent:
      | to                       | mail                                 |
      | mailed-<run>@example.com | subject: You've been invited         |+
      |                          | link: /mail-link-pages/accept-invite |

  Scenario: an invitation accepted with its token activates the user
    Given the rows of directus_roles:
      | id             | name          |
      | <invitee-role> | invitee-<run> |
    And the rows of directus_users:
      | id          | role           | status  |
      | <accepting> | <invitee-role> | invited |
    And the rows of directus_user_emails:
      | id        | user        | address                     |
      | <address> | <accepting> | accepting-<run>@example.com |
    Then these requests get these responses:
      | request                                | response                     |
      | method: POST                           | code: 204                    |+
      | path: /users/invite/accept             |                              |
      | payload:                               |                              |
      |   token: !jwt                          |                              |
      |     email: accepting-<run>@example.com |                              |
      |     scope: invite                      |                              |
      |   password: accepted-password          |                              |
      | method: GET                            | code: 200                    |+
      | path: /users                           | body:                        |
      | query:                                 |   data:                      |
      |   fields:                              |     - status: active         |
      |     - status                           |       password: '**********' |
      |     - password                         |       emails:                |
      |     - emails.identities.kind           |       - identities:          |
      |   filter[emails][address][_eq]: >-     |         - kind: mail-link    |
      |     accepting-<run>@example.com        |                              |
      | method: POST                           | code: 200                    |+
      | path: /auth/login/email                |                              |
      | payload:                               |                              |
      |   email: accepting-<run>@example.com   |                              |
      |   password: accepted-password          |                              |
    And on postgres the requests ran these statements:
      | request | table                    | select | insert | update | delete |
      | 1       | directus_sessions        | 0      | 0      | 0      | 1      |
      | 1       | directus_settings        | 1      | 0      | 0      | 0      |
      | 1       | directus_user_emails     | 3      | 0      | 0      | 0      |
      | 1       | directus_user_identities | 2      | 1      | 0      | 0      |
      | 1       | directus_users           | 2      | 0      | 1      | 0      |
      | 3       | directus_access          | 2      | 0      | 0      | 0      |
      | 3       | directus_activity        | 0      | 1      | 0      | 0      |
      | 3       | directus_roles           | 1      | 0      | 0      | 0      |
      | 3       | directus_sessions        | 0      | 1      | 0      | 1      |
      | 3       | directus_settings        | 1      | 0      | 0      | 0      |
      | 3       | directus_user_emails     | 1      | 0      | 0      | 0      |
      | 3       | directus_users           | 2      | 0      | 1      | 0      |

  Scenario: an invitation token is refused for another scope or a user not invited
    Given the rows of directus_users:
      | id       |
      | <active> |
    And the rows of directus_user_emails:
      | id             | user     | address                  |
      | <active-email> | <active> | active-<run>@example.com |
    Then these requests get these responses:
      | request                             | response                                |
      | method: POST                        | code: 403                               |+
      | path: /users/invite/accept          | body:                                   |
      | payload:                            |   errors:                               |
      |   token: !jwt                       |     - message: Not an invite token      |
      |     email: active-<run>@example.com |                                         |
      |     scope: password-reset           |                                         |
      |   password: accepted-password       |                                         |
      | method: POST                        | code: 400                               |+
      | path: /users/invite/accept          | body:                                   |
      | payload:                            |   errors:                               |
      |   token: !jwt                       |     - message: >-                       |
      |     email: active-<run>@example.com |         Invalid payload. Email address  |
      |     scope: invite                   |         active-<run>@example.com hasn't |
      |   password: accepted-password       |         been invited.                   |
      | method: GET                         | code: 200                               |+
      | path: /users                        | body:                                   |
      | query:                              |   data:                                 |
      |   fields: status,password           |     - status: active                    |
      |   filter[emails][address][_eq]: >-  |       password: null                    |
      |     active-<run>@example.com        |                                         |
    And on postgres the requests ran these statements:
      | request | table                    | select | insert | update | delete |
      | 1       | directus_users           | 1      | 0      | 0      | 0      |
      | 2       | directus_user_emails     | 1      | 0      | 0      | 0      |
      | 2       | directus_user_identities | 1      | 0      | 0      | 0      |
      | 2       | directus_users           | 2      | 0      | 0      | 0      |

  Scenario: an invitation to a URL off the allow list creates no user
    Given the rows of directus_roles:
      | id             | name          |
      | <refused-role> | refused-<run> |
    Then these requests get these responses:
      | request                            | response                                |
      | method: POST                       | code: 400                               |+
      | path: /users/invite                | body:                                   |
      | payload:                           |   errors:                               |
      |   email: refused-<run>@example.com |     - message: >-                       |
      |   role: <refused-role>             |         Invalid payload. URL            |
      |   invite_url: >-                   |         "https://elsewhere.test/accept" |
      |     https://elsewhere.test/accept  |         can't be used to invite users.  |
      | method: GET                        | code: 200                               |+
      | path: /users                       | body:                                   |
      | query:                             |   data: []                              |
      |   fields: id                       |                                         |
      |   filter[emails][address][_eq]: >- |                                         |
      |     refused-<run>@example.com      |                                         |
    And on postgres the requests ran these statements:
      | request | table                | select | insert | update | delete |
      | 1       | directus_user_emails | 1      | 0      | 0      | 0      |
      | 1       | directus_users       | 1      | 0      | 0      | 0      |

  Scenario: a user invited again to a URL off the allow list is refused
    Given the rows of directus_roles:
      | id           | name        |
      | <again-role> | again-<run> |
    And the rows of directus_users:
      | id      | role         | status  |
      | <again> | <again-role> | invited |
      | <known> | null         | active  |
    And the rows of directus_user_emails:
      | id            | user    | address                 |
      | <again-email> | <again> | again-<run>@example.com |
      | <known-email> | <known> | known-<run>@example.com |
    Then these requests get these responses:
      | request                           | response                                |
      | method: POST                      | code: 400                               |+
      | path: /users/invite               | body:                                   |
      | payload:                          |   errors:                               |
      |   email: again-<run>@example.com  |     - message: >-                       |
      |   role: <again-role>              |         Invalid payload. URL            |
      |   invite_url: >-                  |         "https://elsewhere.test/accept" |
      |     https://elsewhere.test/accept |         can't be used to invite users.  |
      | method: POST                      | code: 400                               |+
      | path: /users/invite               | body:                                   |
      | payload:                          |   errors:                               |
      |   email: known-<run>@example.com  |     - message: >-                       |
      |   role: <again-role>              |         Invalid payload. URL            |
      |   invite_url: >-                  |         "https://elsewhere.test/accept" |
      |     https://elsewhere.test/accept |         can't be used to invite users.  |
    And on postgres the requests ran these statements:
      | request | table                    | select | insert | update | delete |
      | 1       | directus_user_emails     | 1      | 0      | 0      | 0      |
      | 1       | directus_user_identities | 1      | 0      | 0      | 0      |
      | 1       | directus_users           | 2      | 0      | 0      | 0      |
      | 2       | directus_user_emails     | 1      | 0      | 0      | 0      |
      | 2       | directus_user_identities | 1      | 0      | 0      | 0      |
      | 2       | directus_users           | 2      | 0      | 0      | 0      |

  Scenario: graphql invites a user into the one role it names
    Given the rows of directus_roles:
      | id             | name          |
      | <graphql-role> | graphql-<run> |
    Then these requests get these responses:
      | request                                 | response                   |
      | method: POST                            | code: 200                  |+
      | path: /graphql/system                   | body:                      |
      | payload:                                |   data:                    |
      |   query: >-                             |     users_invite: true     |
      |     mutation { users_invite(            |                            |
      |     email: "graphql-<run>@example.com", |                            |
      |     role: "<graphql-role>") }           |                            |
      | method: GET                             | code: 200                  |+
      | path: /users                            | body:                      |
      | query:                                  |   data:                    |
      |   fields: status,role                   |     - status: invited      |
      |   filter[emails][address][_eq]: >-      |       role: <graphql-role> |
      |     graphql-<run>@example.com           |                            |
    And on postgres the requests ran these statements:
      | request | table                | select | insert | update | delete |
      | 1       | directus_activity    | 0      | 2      | 0      | 0      |
      | 1       | directus_revisions   | 0      | 2      | 1      | 0      |
      | 1       | directus_user_emails | 3      | 1      | 0      | 0      |
      | 1       | directus_users       | 1      | 1      | 0      | 0      |

  Scenario: a user invited again into the same role keeps their invitation
    Given the rows of directus_roles:
      | id          | name       |
      | <same-role> | same-<run> |
    And the rows of directus_users:
      | id          | role        | status  |
      | <same-user> | <same-role> | invited |
    And the rows of directus_user_emails:
      | id                | user        | address                |
      | <same-user-email> | <same-user> | same-<run>@example.com |
    Then these requests get these responses:
      | request                            | response                |
      | method: POST                       | code: 204               |+
      | path: /users/invite                |                         |
      | payload:                           |                         |
      |   email: same-<run>@example.com    |                         |
      |   role: <same-role>                |                         |
      | method: GET                        | code: 200               |+
      | path: /users                       | body:                   |
      | query:                             |   data:                 |
      |   fields: status,role              |     - status: invited   |
      |   filter[emails][address][_eq]: >- |       role: <same-role> |
      |     same-<run>@example.com         |                         |
    And on postgres the requests ran these statements:
      | request | table                    | select | insert | update | delete |
      | 1       | directus_user_emails     | 1      | 0      | 0      | 0      |
      | 1       | directus_user_identities | 1      | 0      | 0      | 0      |
      | 1       | directus_users           | 2      | 0      | 0      | 0      |

  Scenario: a non-admin's invite is written under the inviter's name (88 A')
    Given these requests are sent:
      | request                                  | response  |
      | method: POST                             | code: 200 |+
      | path: /policies                          |           |
      | payload:                                 |           |
      |   id: <inviter-policy>                   |           |
      |   name: inviter-<run>                    |           |
      |   app_access: true                       |           |
      |   admin_access: false                    |           |
      |   permissions:                           |           |
      |     - collection: directus_users         |           |
      |       action: create                     |           |
      |       fields:                            |           |
      |         - role                           |           |
      |         - status                         |           |
      | method: POST                             | code: 200 |+
      | path: /users                             |           |
      | payload:                                 |           |
      |   id: <inviter>                          |           |
      |   token: <inviter-token>                 |           |
      |   emails:                                |           |
      |     - address: inviter-<run>@example.com |           |
      |   policies:                              |           |
      |     - policy: <inviter-policy>           |           |
    And the rows of directus_roles:
      | id             | name          |
      | <invitee-role> | invitee-<run> |
    Then these requests get these responses:
      | request                                   | response                   |
      | as: <inviter-token>                       | code: 204                  |+
      | method: POST                              |                            |
      | path: /users/invite                       |                            |
      | payload:                                  |                            |
      |   email: invited-<run>@example.com        |                            |
      |   role: <invitee-role>                    |                            |
      | method: GET                               | code: 200                  |+
      | path: /users                              | body:                      |
      | query:                                    |   data:                    |
      |   fields: status,role                     |     - status: invited      |
      |   filter[emails][address][_eq]: >-        |       role: <invitee-role> |
      |     invited-<run>@example.com             |                            |
      | method: GET                               | code: 200                  |+
      | path: /activity                           | body:                      |
      | query:                                    |   data:                    |
      |   fields: action,user                     |     - action: create       |
      |   filter[collection][_eq]: directus_users |       user: <inviter>      |
      |   filter[user][_eq]: <inviter>            |                            |
      |   filter[action][_eq]: create             |                            |
