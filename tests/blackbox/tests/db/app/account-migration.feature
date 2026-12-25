Feature: The migration to addresses and identities keeps every account

  `directus database migrate:latest` moves what `directus_users` held, one
  `email` and one SSO identifier, to the rows of `directus_user_emails` and
  `directus_user_identities`, and the rules reading them with it;
  `migrate:down` moves them back. Either refuses rather than lose a login, and
  a refused run leaves the database as it was.

  - Each scenario runs the built command on a Postgres database of its own,
    made empty of accounts and rules by the same commands.
  - `staff` is a password provider of upstream's `AUTH_STAFF_DRIVER: local`,
    `google` is an SSO one.
  - `<ada>` stands for one uuid over the scenario, sorted by first use. The
    policy a permission names is written with it.
  - An after cell lists every row its tables hold, over the columns it names.

  Scenario: an account keeps its address, its SSO login and its sessions (168 A)
    Given a database migrated up to the release before identities
    When these rows are migrated to the latest:
      | before                           | after                            |
      | directus_users:                  | directus_user_emails:            |+
      |   - id: <ada>                    |   - user: <ada>                  |
      |     email: Ada@example.com       |     address: Ada@example.com     |
      | directus_sessions:               |     contact: true                |
      |   - token: of-ada                | directus_sessions:               |
      |     user: <ada>                  |   - token: of-ada                |
      |     expires: 2099-01-01          |     login_kind: null             |
      |                                  |     login_value: null            |
      | directus_users:                  | directus_user_emails:            |+
      |   - id: <bob>                    |   - user: <bob>                  |
      |     email: bob@example.com       |     address: bob@example.com     |
      |     provider: staff              |     contact: true                |
      | directus_users:                  | directus_user_emails:            |+
      |   - id: <cleo>                   |   - user: <cleo>                 |
      |     email: cleo@example.com      |     address: cleo@example.com    |
      |     provider: google             |     contact: true                |
      |     external_identifier: cleo-1  | directus_user_identities:        |
      |     auth_data:                   |   - user: <cleo>                 |
      |       refreshToken: cleo-refresh |     kind: google                 |
      | directus_sessions:               |     value: cleo-1                |
      |   - token: of-cleo               |     email: null                  |
      |     user: <cleo>                 |     auth_data:                   |
      |     expires: 2099-01-01          |       refreshToken: cleo-refresh |
      |                                  | directus_sessions:               |
      |                                  |   - token: of-cleo               |
      |                                  |     login_kind: google           |
      |                                  |     login_value: cleo-1          |
      | directus_users:                  | directus_user_emails:            |+
      |   - id: <dan>                    |   - user: <dan>                  |
      |     email: dan@example.com       |     address: dan@example.com     |
      |     provider: google             |     contact: true                |
      |                                  | directus_user_identities:        |
      |                                  |   - user: <dan>                  |
      |                                  |     kind: google                 |
      |                                  |     value: dan@example.com       |
      |                                  |     email: null                  |
      |                                  |     auth_data: null              |
      | directus_users:                  | directus_user_identities:        |+
      |   - id: <eve>                    |   - user: <eve>                  |
      |     provider: google             |     kind: google                 |
      |     external_identifier: eve-1   |     value: eve-1                 |
      |                                  |     email: null                  |
      |                                  |     auth_data: null              |

  Scenario: a permission on the moved columns reads their rows (109 B, 86 C', 308 A)
    Given a database migrated up to the release before identities
    When these rows are migrated to the latest:
      | before                          | after                                    |
      | directus_permissions:           | directus_permissions:                    |+
      |   - policy: <both>              |   - policy: <both>                       |
      |     collection: directus_users  |     collection: directus_users           |
      |     action: read                |     action: read                         |
      |     fields: "email,\            |     fields: "emails,contact_email,\      |
      |       external_identifier"      |       identities,primary_identifier"     |
      |     permissions:                |     permissions:                         |
      |       _and:                     |       _and:                              |
      |         - email: {_eq: a@b.c}   |         - emails:                        |
      |         - status: {_eq: active} |             _some:                       |
      |                                 |               address: {_eq: a@b.c}      |
      |                                 |         - status: {_eq: active}          |
      |                                 |   - policy: <both>                       |
      |                                 |     collection: directus_user_emails     |
      |                                 |     action: read                         |
      |                                 |     fields: "id,address,contact,\        |
      |                                 |       date_created"                      |
      |                                 |     permissions:                         |
      |                                 |       user:                              |
      |                                 |         _and:                            |
      |                                 |           - emails:                      |
      |                                 |               address: {_eq: a@b.c}      |
      |                                 |           - status: {_eq: active}        |
      |                                 |   - policy: <both>                       |
      |                                 |     collection: directus_user_identities |
      |                                 |     action: read                         |
      |                                 |     fields: id,kind,value,date_created   |
      |                                 |     permissions:                         |
      |                                 |       user:                              |
      |                                 |         _and:                            |
      |                                 |           - emails:                      |
      |                                 |               address: {_eq: a@b.c}      |
      |                                 |           - status: {_eq: active}        |
      | directus_permissions:           | directus_permissions:                    |+
      |   - policy: <all>               |   - policy: <all>                        |
      |     collection: directus_users  |     collection: directus_users           |
      |     action: read                |     action: read                         |
      |     fields: "*"                 |     fields: "*"                          |
      |                                 |     permissions: null                    |
      |                                 |   - policy: <all>                        |
      |                                 |     collection: directus_user_emails     |
      |                                 |     action: read                         |
      |                                 |     fields: "id,address,contact,\        |
      |                                 |       date_created"                      |
      |                                 |     permissions: {}                      |
      |                                 |   - policy: <all>                        |
      |                                 |     collection: directus_user_identities |
      |                                 |     action: read                         |
      |                                 |     fields: id,kind,value,date_created   |
      |                                 |     permissions: {}                      |
      | directus_permissions:           | directus_permissions:                    |+
      |   - policy: <provider>          |   - policy: <provider>                   |
      |     collection: directus_users  |     collection: directus_users           |
      |     action: read                |     action: read                         |
      |     fields: id,provider         |     fields: id,identities                |
      |   - policy: <provider>          |     permissions: null                    |
      |     collection: directus_users  |   - policy: <provider>                   |
      |     action: read                |     collection: directus_users           |
      |     fields: provider            |     action: read                         |
      |                                 |     fields: identities                   |
      |                                 |     permissions: null                    |
      |                                 |   - policy: <provider>                   |
      |                                 |     collection: directus_user_identities |
      |                                 |     action: read                         |
      |                                 |     fields: id,kind,date_created         |
      |                                 |     permissions: {}                      |
      | directus_permissions:           | directus_permissions:                    |+
      |   - policy: <writes>            |   - policy: <writes>                     |
      |     collection: directus_users  |     collection: directus_users           |
      |     action: update              |     action: update                       |
      |     fields: first_name,email    |     fields: first_name,emails            |
      |                                 |     permissions: null                    |
      | directus_permissions:           | directus_permissions:                    |+
      |   - policy: <mail>              |   - policy: <mail>                       |
      |     collection: directus_users  |     collection: directus_users           |
      |     action: read                |     action: read                         |
      |     fields: email               |     fields: emails,contact_email         |
      |   - policy: <locks>             |     permissions: null                    |
      |     collection: directus_users  |   - policy: <mail>                       |
      |     action: update              |     collection: directus_user_emails     |
      |     fields: status,provider     |     action: read                         |
      |   - policy: <locks>             |     fields: "id,address,contact,\        |
      |     collection: directus_users  |       date_created"                      |
      |     action: delete              |     permissions: {}                      |
      |                                 |   - policy: <locks>                      |
      |                                 |     collection: directus_users           |
      |                                 |     action: update                       |
      |                                 |     fields: status                       |
      |                                 |     permissions: null                    |
      |                                 |   - policy: <locks>                      |
      |                                 |     collection: directus_users           |
      |                                 |     action: delete                       |
      |                                 |     fields: null                         |
      |                                 |     permissions: null                    |

  Scenario: a rule on the user's own email compares to their addresses (78 D, 330 B)
    Given a database migrated up to the release before identities
    When these rows are migrated to the latest:
      | before                            | after                                      |
      | directus_permissions:             | directus_permissions:                      |+
      |   - policy: <notes>               |   - policy: <notes>                        |
      |     collection: notes             |     permissions:                           |
      |     action: create                |       _or:                                 |
      |     permissions:                  |       - owner:                             |
      |       _or:                        |          _in: $CURRENT_USER.emails.address |
      |       - owner:                    |       - shared: {_eq: true}                |
      |          _eq: $CURRENT_USER.email |     validation:                            |
      |       - shared: {_eq: true}       |       owner:                               |
      |     validation:                   |         _in: $CURRENT_USER.emails.address  |
      |       owner:                      |     presets:                               |
      |         _eq: $CURRENT_USER.email  |       owner: $CURRENT_USER.contact_email   |
      |     presets:                      |       editors:                             |
      |       owner: $CURRENT_USER.email  |       - $CURRENT_USER.contact_email        |
      |       editors:                    | directus_fields:                           |
      |       - $CURRENT_USER.email       |   - field: owner                           |
      | directus_fields:                  |     validation:                            |
      |   - collection: notes             |       _and:                                |
      |     field: owner                  |       - owner:                             |
      |     validation:                   |          _in: $CURRENT_USER.emails.address |
      |       _and:                       |   - field: label                           |
      |       - owner:                    |     validation:                            |
      |          _eq: $CURRENT_USER.email |       label: {_nnull: true}                |
      |   - collection: notes             |                                            |
      |     field: label                  |                                            |
      |     validation:                   |                                            |
      |       label: {_nnull: true}       |                                            |

  Scenario: an account or a rule the migration would break refuses it
    Given a database migrated up to the release before identities
    Then each of these rows is refused by a migration to the latest:
      | rows                                  | error                                |
      | directus_users:                       | directus_users holds one identity,   |+
      |   - id: <ada>                         | case aside, on more than one user:   |
      |     email: ada@example.com            | ["email","ada@example.com"] (users   |
      |   - id: <bob>                         | ["<ada>","<bob>"]). Give each user   |
      |     email: ADA@example.com            | its own email and external           |
      |                                       | identifier, then run the migrations  |
      |                                       | again.                               |
      | directus_users:                       | The users ["<cleo>"] hold no email,  |+
      |   - id: <cleo>                        | and no external identifier of an SSO |
      |     provider: google                  | provider: give each one, then run    |
      |                                       | the migrations again.                |
      | directus_users:                       | The password users ["<dan>"] hold an |+
      |   - id: <dan>                         | external_identifier or auth_data     |
      |     email: dan@example.com            | this migration drops: clear them,    |
      |     provider: staff                   | then migrate.                        |
      |     external_identifier: dan-1        |                                      |
      | directus_permissions:                 | The permissions [9001] validate      |+
      |   - id: 9001                          | "email" on a directus_users create,  |
      |     policy: <create>                  | which emails replace: drop the rule, |
      |     collection: directus_users        | then migrate.                        |
      |     action: create                    |                                      |
      |     validation:                       |                                      |
      |       email: {_eq: a@b.c}             |                                      |
      | directus_relations:                   | The permissions                      |+
      |   - many_collection: notes            | [9002,9003,9004,9005,9006] name a    |
      |     many_field: author                | column of directus_users the emails  |
      |     one_collection: directus_users    | and identities replace: rewrite      |
      |     one_field: notes                  | them, then migrate.                  |
      | directus_permissions:                 |                                      |
      |   - id: 9002                          |                                      |
      |     policy: <through-m2o>             |                                      |
      |     collection: notes                 |                                      |
      |     action: read                      |                                      |
      |     permissions:                      |                                      |
      |       author:                         |                                      |
      |         email: {_nnull: true}         |                                      |
      |   - id: 9003                          |                                      |
      |     policy: <through-o2m>             |                                      |
      |     collection: directus_users        |                                      |
      |     action: read                      |                                      |
      |     permissions:                      |                                      |
      |       notes:                          |                                      |
      |         _some:                        |                                      |
      |           author:                     |                                      |
      |             provider: {_eq: google}   |                                      |
      |   - id: 9004                          |                                      |
      |     policy: <by-function>             |                                      |
      |     collection: directus_users        |                                      |
      |     action: read                      |                                      |
      |     permissions:                      |                                      |
      |       count(auth_data): {_eq: 0}      |                                      |
      |   - id: 9005                          |                                      |
      |     policy: <by-variable>             |                                      |
      |     collection: notes                 |                                      |
      |     action: read                      |                                      |
      |     permissions:                      |                                      |
      |       label:                          |                                      |
      |         _eq: $CURRENT_USER.auth_data  |                                      |
      |   - id: 9006                          |                                      |
      |     policy: <by-collection>           |                                      |
      |     collection: notes                 |                                      |
      |     action: read                      |                                      |
      |     permissions:                      |                                      |
      |       item:directus_users:            |                                      |
      |         email: {_nnull: true}         |                                      |
      |   - id: 9007                          |                                      |
      |     policy: <kept>                    |                                      |
      |     collection: notes                 |                                      |
      |     action: read                      |                                      |
      |     permissions:                      |                                      |
      |       email:                          |                                      |
      |         _eq: $CURRENT_USER.first_name |                                      |
      | directus_fields:                      | The validations of ["notes.owner"]   |+
      |   - collection: notes                 | name a column of directus_users the  |
      |     field: owner                      | emails and identities replace:       |
      |     validation:                       | rewrite them, then migrate.          |
      |       owner:                          |                                      |
      |         _eq: $CURRENT_USER.provider   |                                      |

  Scenario: reverting gives every account its email and SSO identifier back (8 A)
    Given a database migrated up to the identities
    When these rows are reverted to the release before identities:
      | before                                    | after                            |
      | directus_users:                           | directus_users:                  |+
      |   - id: <ada>                             |   - id: <ada>                    |
      | directus_user_emails:                     |     email: ada@example.com       |
      |   - id: <of-ada>                          |     provider: default            |
      |     user: <ada>                           |     external_identifier: null    |
      |     address: ada@example.com              |     auth_data: null              |
      |     contact: true                         |                                  |
      | directus_user_identities:                 |                                  |
      |   - id: <mail-link>                       |                                  |
      |     user: <ada>                           |                                  |
      |     kind: mail-link                       |                                  |
      |     value: <of-ada>                       |                                  |
      |     email: <of-ada>                       |                                  |
      | directus_users:                           | directus_users:                  |+
      |   - id: <cleo>                            |   - id: <cleo>                   |
      | directus_user_emails:                     |     email: cleo@example.com      |
      |   - id: <of-cleo>                         |     provider: google             |
      |     user: <cleo>                          |     external_identifier: cleo-1  |
      |     address: cleo@example.com             |     auth_data:                   |
      |     contact: true                         |       refreshToken: cleo-refresh |
      | directus_user_identities:                 |                                  |
      |   - id: <google>                          |                                  |
      |     user: <cleo>                          |                                  |
      |     kind: google                          |                                  |
      |     value: cleo-1                         |                                  |
      |     auth_data:                            |                                  |
      |       refreshToken: cleo-refresh          |                                  |
      | directus_permissions:                     | directus_permissions:            |+
      |   - policy: <both>                        |   - policy: <both>               |
      |     collection: directus_users            |     collection: directus_users   |
      |     action: read                          |     fields: "email,provider,\    |
      |     fields: "emails,contact_email,\       |       external_identifier"       |
      |       identities,primary_identifier"      |     permissions:                 |
      |     permissions:                          |       _and:                      |
      |       _and:                               |         - email: {_eq: a@b.c}    |
      |         - emails:                         |     validation: null             |
      |             _some:                        |     presets: null                |
      |               address: {_eq: a@b.c}       |                                  |
      |   - policy: <both>                        |                                  |
      |     collection: directus_user_identities  |                                  |
      |     action: read                          |                                  |
      |     fields: id,kind,value,date_created    |                                  |
      | directus_permissions:                     | directus_permissions:            |+
      |   - policy: <provider>                    |   - policy: <provider>           |
      |     collection: directus_users            |     collection: directus_users   |
      |     action: read                          |     fields: id,provider          |
      |     fields: id,identities                 |     permissions: null            |
      |   - policy: <provider>                    |     validation: null             |
      |     collection: directus_user_identities  |     presets: null                |
      |     action: read                          |   - policy: <provider>           |
      |     fields: id,kind,date_created          |     collection: directus_users   |
      |   - policy: <provider>                    |     fields: email                |
      |     collection: directus_users            |     permissions: null            |
      |     action: update                        |     validation: null             |
      |     fields: emails,identities             |     presets: null                |
      | directus_permissions:                     | directus_permissions:            |+
      |   - policy: <notes>                       |   - policy: <notes>              |
      |     collection: notes                     |     collection: notes            |
      |     action: create                        |     fields: "*"                  |
      |     fields: "*"                           |     permissions:                 |
      |     permissions:                          |       owner:                     |
      |       owner:                              |         _eq: $CURRENT_USER.email |
      |         _in: $CURRENT_USER.emails.address |     validation:                  |
      |     validation:                           |       owner:                     |
      |       owner:                              |         _eq: $CURRENT_USER.email |
      |         _in: $CURRENT_USER.emails.address |     presets:                     |
      |     presets:                              |       owner: $CURRENT_USER.email |
      |       owner: $CURRENT_USER.contact_email  | directus_fields:                 |
      | directus_fields:                          |   - field: owner                 |
      |   - collection: notes                     |     validation:                  |
      |     field: owner                          |       owner:                     |
      |     validation:                           |         _eq: $CURRENT_USER.email |
      |       owner:                              |                                  |
      |         _in: $CURRENT_USER.emails.address |                                  |
      | directus_permissions:                     | directus_permissions:            |+
      |   - policy: <hidden>                      |   - policy: <hidden>             |
      |     collection: directus_users            |     collection: directus_users   |
      |     action: read                          |     fields: id                   |
      |     fields: id,identities                 |     permissions:                 |
      |     permissions:                          |       status: {_eq: active}      |
      |       status: {_eq: active}               |     validation: null             |
      |   - policy: <hidden>                      |     presets: null                |
      |     collection: directus_users            |   - policy: <hidden>             |
      |     action: delete                        |     collection: directus_users   |
      |   - policy: <hidden>                      |     fields: null                 |
      |     collection: notes                     |     permissions: null            |
      |     action: read                          |     validation: null             |
      |     fields: label                         |     presets: null                |
      |   - policy: <bare>                        |   - policy: <hidden>             |
      |     collection: >-                        |     collection: notes            |
      |       directus_user_identities            |     fields: label                |
      |     action: read                          |     permissions: null            |
      |                                           |     validation: null             |
      |                                           |     presets: null                |

  Scenario: an account the former columns can't hold refuses the revert (13 A)
    Given a database migrated up to the identities
    Then each of these rows is refused by a revert to the release before:
      | rows                             | error                               |
      | directus_users:                  | The user "<ada>" holds 2 email      |+
      |   - id: <ada>                    | addresses: keep one, then revert    |
      | directus_user_emails:            |                                     |
      |   - id: <first>                  |                                     |
      |     user: <ada>                  |                                     |
      |     address: first@example.com   |                                     |
      |     contact: true                |                                     |
      |   - id: <second>                 |                                     |
      |     user: <ada>                  |                                     |
      |     address: second@example.com  |                                     |
      |     contact: false               |                                     |
      | directus_users:                  | The user "<bob>" holds 2 SSO        |+
      |   - id: <bob>                    | identities: keep one, then revert   |
      | directus_user_identities:        |                                     |
      |   - id: <google>                 |                                     |
      |     user: <bob>                  |                                     |
      |     kind: google                 |                                     |
      |     value: bob-1                 |                                     |
      |   - id: <github>                 |                                     |
      |     user: <bob>                  |                                     |
      |     kind: github                 |                                     |
      |     value: bob-2                 |                                     |
      | directus_users:                  | The users ["<cleo>","<dan>"] hold   |+
      |   - id: <cleo>                   | the same SSO identifier: remove one |
      |   - id: <dan>                    | of these identities, then revert.   |
      | directus_user_identities:        |                                     |
      |   - id: <google>                 |                                     |
      |     user: <cleo>                 |                                     |
      |     kind: google                 |                                     |
      |     value: shared-1              |                                     |
      |   - id: <github>                 |                                     |
      |     user: <dan>                  |                                     |
      |     kind: github                 |                                     |
      |     value: shared-1              |                                     |
      | directus_users:                  | The users ["<eve>"] hold an address |+
      |   - id: <eve>                    | over 128 characters: shorten it,    |
      | directus_user_emails:            | then revert.                        |
      |   - id: <long>                   |                                     |
      |     user: <eve>                  |                                     |
      |     address: <128 x>@example.com |                                     |
      |     contact: true                |                                     |
