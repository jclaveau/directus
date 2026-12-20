Feature: USER_IDENTITY_DELETE_ALLOWED false leaves identity deletes to admins

  - 46 B: no user deletes an identity, be it a `mail-link` proof, a login with
    an address or one without. The refusal comes before the password is asked
    again.
  - An address is still deleted by its owner, and takes its identities.
  - An administrator still deletes an identity.
  - `GET /server/info` tells a front, so that it shows no delete button.
  - The feature runs against an instance of its own, with
    USER_IDENTITY_DELETE_ALLOWED false. A password row holds the argon2 hash of
    `first-password`.
  - A request authenticates as the admin, or with the token its `as` cell
    holds. `<run>` stands for a value unique to the scenario, and any other
    `<name>` for a uuid of its own. A response cell states the keys it checks.

  Scenario: 46 B — a user deletes no identity, an address still takes its own
    Given the rows of directus_users:
      | id    | password                                                              |
      | <own> | $argon2id$v=19$m=1024,p=1,t=1$BcPsdrIsNpFpkpLtDh95FA$PyzvmEPs65/hmc0s |
    And the rows of directus_user_emails:
      | id      | user  | address               | contact |
      | <work>  | <own> | own-<run>@example.com | true    |
      | <gmail> | <own> | own-<run>@gmail.com   | false   |
    And the rows of directus_user_identities:
      | id        | user  | kind      | value   | email   |
      | <proof>   | <own> | mail-link | <work>  | <work>  |
      | <google>  | <own> | google    | g-<run> | <gmail> |
      | <discord> | <own> | discord   | d-<run> | null    |
    Then these requests get these responses:
      | request                              | response                              |
      | method: POST                         | code: 200                             |+
      | path: /auth/login/email              |                                       |
      | payload:                             |                                       |
      |   email: own-<run>@example.com       |                                       |
      |   password: first-password           |                                       |
      |   mode: session                      |                                       |
      | remember_session: own-session        |                                       |
      | as: <own-session>                    | code: 403                             |+
      | method: DELETE                       | body:                                 |
      | path: /users/me/identities/<proof>   |   errors:                             |
      |                                      |     - message: >-                     |
      |                                      |         Only an administrator deletes |
      |                                      |         an identity:                  |
      |                                      |         USER_IDENTITY_DELETE_ALLOWED  |
      |                                      |         is false                      |
      |                                      |       extensions:                     |
      |                                      |         code: FORBIDDEN               |
      | as: <own-session>                    | code: 403                             |+
      | method: DELETE                       | body:                                 |
      | path: /users/me/identities/<google>  |   errors:                             |
      |                                      |     - message: >-                     |
      |                                      |         Only an administrator deletes |
      |                                      |         an identity:                  |
      |                                      |         USER_IDENTITY_DELETE_ALLOWED  |
      |                                      |         is false                      |
      |                                      |       extensions:                     |
      |                                      |         code: FORBIDDEN               |
      | as: <own-session>                    | code: 403                             |+
      | method: DELETE                       | body:                                 |
      | path: /users/me/identities/<discord> |   errors:                             |
      |                                      |     - message: >-                     |
      |                                      |         Only an administrator deletes |
      |                                      |         an identity:                  |
      |                                      |         USER_IDENTITY_DELETE_ALLOWED  |
      |                                      |         is false                      |
      |                                      |       extensions:                     |
      |                                      |         code: FORBIDDEN               |
      | as: <own-session>                    | code: 204                             |+
      | method: POST                         |                                       |
      | path: /auth/reauthenticate           |                                       |
      | payload:                             |                                       |
      |   password: first-password           |                                       |
      | as: <own-session>                    | code: 204                             |+
      | method: DELETE                       |                                       |
      | path: /users/me/emails/<gmail>       |                                       |
      | method: GET                          | code: 200                             |+
      | path: /users/<own>                   | body:                                 |
      | query:                               |   data:                               |
      |   fields:                            |     identities:                       |
      |     - identities.kind                |       - kind: discord                 |
      |   deep:                              |       - kind: mail-link               |
      |     identities:                      |                                       |
      |       _sort: kind                    |                                       |

  Scenario: 46 B — an administrator deletes the identity of a user
    Given the rows of directus_users:
      | id    |
      | <own> |
    And the rows of directus_user_emails:
      | id     | user  | address               | contact |
      | <work> | <own> | own-<run>@example.com | true    |
    And the rows of directus_user_identities:
      | id       | user  | kind      | value   | email  |
      | <proof>  | <own> | mail-link | <work>  | <work> |
      | <google> | <own> | google    | g-<run> | <work> |
    Then these requests get these responses:
      | request               | response                |
      | method: PATCH         | code: 200               |+
      | path: /users/<own>    | body:                   |
      | query:                |   data:                 |
      |   fields:             |     identities:         |
      |     - identities.kind |       - kind: mail-link |
      | payload:              |                         |
      |   identities:         |                         |
      |     delete:           |                         |
      |       - <google>      |                         |

  Scenario: 46 B — a user reads that no user deletes an identity
    Given the rows of directus_users:
      | id    | token     |
      | <own> | own-<run> |
    Then these requests get these responses:
      | request            | response                             |
      | as: own-<run>      | code: 200                            |+
      | method: GET        | body:                                |
      | path: /server/info |   data:                              |
      |                    |     userIdentityDeleteAllowed: false |
