Feature: An SSO register creates the user, a later login updates it

  - The instance trusts two identity providers the file starts on ports of
    their own: `mockoauth` speaks OAuth2, `mockopenid` speaks OpenID and signs
    an `id_token`. Both sync the user's profile on every login.
  - A `login: <provider>` row walks the code flow, the provider answering
    `profile`; `remember_session: name` keeps the Directus refresh token it
    got, which `<name>` stands for afterwards. A `register: <provider>` row
    walks it from `/users/register/<provider>`, which creates the account the
    provider's identity logs in: a login never creates one.
  - A login's `registered_client` changes the client the provider knows for
    that login only. The provider refuses a token request naming another
    `client_id` or `client_secret` with `invalid_client`, which Directus
    answers 503; a `redirect_uri` outside its `redirect_uris` with
    `invalid_grant`, on which Directus sends the browser back to log in again.
  - `mockoauth` tells no verified address and `mockopenid` tells it in
    `email_verified`: the account gets the address its provider verified only,
    both letting a login in without one (REQUIRE_VERIFIED_EMAIL false).
  - Public registration is a setting every user shares: the feature opens it,
    and puts it back as it found it once its scenarios ran. `mockclosed`, a
    third OAuth2 provider `mockoauth` answers for, closes it for itself
    (ALLOW_PUBLIC_REGISTRATION false).
  - A row's `flow_cookie` is the flow cookie its callback sends in place of
    the one the start signed, `''` sending none; `<public_url>` stands for the
    instance's PUBLIC_URL, `<user_login_url>` for its USER_LOGIN_URL.
  - The providers hand `<sub>-refresh-<n>` out as refresh tokens, n counting
    the ones that subject got. Directus stores the one a login brings, then
    trades it at once, and again on every refresh: it keeps the last one, in
    `auth_data`, which a read conceals.
  - Both give the group "staff" the role 5b3e8f0a-... (sso_staff), the
    group "auditors" the role 0c6f2a9d-... (sso_auditors), anyone else the
    default role d70c0943-... A user in several mapped groups gets one role:
    the first the mapping lists. Only the register maps it: a later login
    keeps the role (2).
  - Any other row is a request as the admin.

  Scenario: an OAuth2 register creates the user, a later login updates it
    Then these requests get these responses:
      | request                        | response                                   |
      | register: mockoauth            | code: 200                                  |+
      | profile:                       |                                            |
      |   sub: ada-oauth               |                                            |
      |   email: ada@sso.example.com   |                                            |
      |   given_name: Ada              |                                            |
      |   family_name: Lovelace        |                                            |
      |   groups: [staff]              |                                            |
      | method: GET                    | code: 200                                  |+
      | path: /users                   | body:                                      |
      | query:                         |   data:                                    |
      |   fields:                      |   - identities:                            |
      |     - identities.kind          |     - kind: mockoauth                      |
      |     - identities.value         |       value: ada-oauth                     |
      |     - identities.email         |       email: null                          |
      |     - identities.auth_data     |       auth_data: '**********'              |
      |     - first_name               |                                            |
      |     - last_name                |     first_name: Ada                        |
      |     - role                     |     last_name: Lovelace                    |
      |   filter:                      |     role: >-                               |
      |     identities:                |       5b3e8f0a-9c41-4d6e-8a2f-1c7d3e9b6a04 |
      |       value:                   |                                            |
      |         _eq: ada-oauth         |                                            |
      | login: mockoauth               | code: 200                                  |+
      | profile:                       |                                            |
      |   sub: ada-oauth               |                                            |
      |   email: ada@sso.example.com   |                                            |
      |   given_name: Augusta          |                                            |
      |   family_name: King            |                                            |
      |   groups: []                   |                                            |
      | remember_session: ada_session  |                                            |
      | method: GET                    | code: 200                                  |+
      | path: /users                   | body:                                      |
      | query:                         |   data:                                    |
      |   fields:                      |   - identities:                            |
      |     - identities.kind          |     - kind: mockoauth                      |
      |     - identities.value         |       value: ada-oauth                     |
      |     - identities.email         |       email: null                          |
      |     - identities.auth_data     |       auth_data: '**********'              |
      |     - first_name               |                                            |
      |     - last_name                |     first_name: Augusta                    |
      |     - role                     |     last_name: King                        |
      |   filter:                      |     role: >-                               |
      |     identities:                |       5b3e8f0a-9c41-4d6e-8a2f-1c7d3e9b6a04 |
      |       value:                   |                                            |
      |         _eq: ada-oauth         |                                            |
      | method: POST                   | code: 200                                  |+
      | path: /auth/refresh            |                                            |
      | payload:                       |                                            |
      |   refresh_token: <ada_session> |                                            |
      |   mode: json                   |                                            |
      | method: GET                    | code: 200                                  |+
      | path: /users                   | body:                                      |
      | query:                         |   data:                                    |
      |   fields:                      |   - identities:                            |
      |     - identities.kind          |     - kind: mockoauth                      |
      |     - identities.auth_data     |       auth_data: '**********'              |
      |   filter:                      |                                            |
      |     identities:                |                                            |
      |       value:                   |                                            |
      |         _eq: ada-oauth         |                                            |

  Scenario: an OpenID register creates the user, a later login updates it
    Then these requests get these responses:
      | request                          | response                                   |
      | register: mockopenid             | code: 200                                  |+
      | profile:                         |                                            |
      |   sub: grace-openid              |                                            |
      |   email: grace@sso.example.com   |                                            |
      |   email_verified: true           |                                            |
      |   given_name: Grace              |                                            |
      |   family_name: Hopper            |                                            |
      | method: GET                      | code: 200                                  |+
      | path: /users                     | body:                                      |
      | query:                           |   data:                                    |
      |   fields:                        |   - identities:                            |
      |     - identities.kind            |     - kind: mockopenid                     |
      |     - identities.value           |       value: grace-openid                  |
      |     - identities.auth_data       |       auth_data: '**********'              |
      |     - emails.address             |     emails:                                |
      |     - emails.verified            |     - address: grace@sso.example.com       |
      |     - first_name                 |       verified: true                       |
      |     - last_name                  |     first_name: Grace                      |
      |     - role                       |     last_name: Hopper                      |
      |   filter:                        |     role: >-                               |
      |     identities:                  |       d70c0943-5b55-4c5d-a613-f539a27a57f5 |
      |       value:                     |                                            |
      |         _eq: grace-openid        |                                            |
      | login: mockopenid                | code: 200                                  |+
      | profile:                         |                                            |
      |   sub: grace-openid              |                                            |
      |   email: grace@sso.example.com   |                                            |
      |   email_verified: true           |                                            |
      |   given_name: Amazing            |                                            |
      |   family_name: Grace             |                                            |
      | remember_session: grace_session  |                                            |
      | method: GET                      | code: 200                                  |+
      | path: /users                     | body:                                      |
      | query:                           |   data:                                    |
      |   fields:                        |   - identities:                            |
      |     - identities.kind            |     - kind: mockopenid                     |
      |     - identities.value           |       value: grace-openid                  |
      |     - identities.auth_data       |       auth_data: '**********'              |
      |     - emails.address             |     emails:                                |
      |     - emails.verified            |     - address: grace@sso.example.com       |
      |     - first_name                 |       verified: true                       |
      |     - last_name                  |     first_name: Amazing                    |
      |     - role                       |     last_name: Grace                       |
      |   filter:                        |     role: >-                               |
      |     identities:                  |       d70c0943-5b55-4c5d-a613-f539a27a57f5 |
      |       value:                     |                                            |
      |         _eq: grace-openid        |                                            |
      | method: POST                     | code: 200                                  |+
      | path: /auth/refresh              |                                            |
      | payload:                         |                                            |
      |   refresh_token: <grace_session> |                                            |
      |   mode: json                     |                                            |
      | method: GET                      | code: 200                                  |+
      | path: /users                     | body:                                      |
      | query:                           |   data:                                    |
      |   fields:                        |   - identities:                            |
      |     - identities.kind            |     - kind: mockopenid                     |
      |     - identities.auth_data       |       auth_data: '**********'              |
      |   filter:                        |                                            |
      |     identities:                  |                                            |
      |       value:                     |                                            |
      |         _eq: grace-openid        |                                            |

  Scenario: an OAuth2 user in two mapped groups gets the role mapped first
    Then these requests get these responses:
      | request                      | response                                   |
      | register: mockoauth          | code: 200                                  |+
      | profile:                     |                                            |
      |   sub: kay-oauth             |                                            |
      |   email: kay@sso.example.com |                                            |
      |   given_name: Kay            |                                            |
      |   family_name: Antonelli     |                                            |
      |   groups: [auditors, staff]  |                                            |
      | method: GET                  | code: 200                                  |+
      | path: /users                 | body:                                      |
      | query:                       |   data:                                    |
      |   fields:                    |   - role: >-                               |
      |     - role                   |       5b3e8f0a-9c41-4d6e-8a2f-1c7d3e9b6a04 |
      |   filter:                    |                                            |
      |     identities:              |                                            |
      |       value:                 |                                            |
      |         _eq: kay-oauth       |                                            |
      | login: mockoauth             | code: 200                                  |+
      | profile:                     |                                            |
      |   sub: kay-oauth             |                                            |
      |   email: kay@sso.example.com |                                            |
      |   given_name: Kay            |                                            |
      |   family_name: Antonelli     |                                            |
      |   groups: [auditors]         |                                            |
      | method: GET                  | code: 200                                  |+
      | path: /users                 | body:                                      |
      | query:                       |   data:                                    |
      |   fields:                    |   - role: >-                               |
      |     - role                   |       5b3e8f0a-9c41-4d6e-8a2f-1c7d3e9b6a04 |
      |   filter:                    |                                            |
      |     identities:              |                                            |
      |       value:                 |                                            |
      |         _eq: kay-oauth       |                                            |
    And on postgres the requests ran these statements:
      | request | table                    | select | insert | update | delete | with |
      | 1       | directus_access          | 2      | 0      | 0      | 0      | 0    |
      | 1       | directus_activity        | 0      | 1      | 0      | 0      | 0    |
      | 1       | directus_roles           | 1      | 0      | 0      | 0      | 0    |
      | 1       | directus_sessions        | 0      | 1      | 0      | 1      | 0    |
      | 1       | directus_settings        | 2      | 0      | 0      | 0      | 0    |
      | 1       | directus_user_identities | 3      | 1      | 1      | 0      | 0    |
      | 1       | directus_users           | 1      | 1      | 1      | 0      | 0    |
      | 2       | directus_users           | 2      | 0      | 0      | 0      | 0    |
      | 3       | directus_access          | 3      | 0      | 0      | 0      | 0    |
      | 3       | directus_activity        | 0      | 1      | 0      | 0      | 0    |
      | 3       | directus_roles           | 2      | 0      | 0      | 0      | 0    |
      | 3       | directus_sessions        | 0      | 1      | 0      | 1      | 0    |
      | 3       | directus_settings        | 1      | 0      | 0      | 0      | 0    |
      | 3       | directus_user_identities | 3      | 0      | 2      | 0      | 0    |
      | 3       | directus_users           | 2      | 0      | 2      | 0      | 0    |
      | 4       | directus_access          | 2      | 0      | 0      | 0      | 0    |
      | 4       | directus_collections     | 1      | 0      | 0      | 0      | 0    |
      | 4       | directus_fields          | 1      | 0      | 0      | 0      | 0    |
      | 4       | directus_relations       | 1      | 0      | 0      | 0      | 0    |
      | 4       | directus_roles           | 1      | 0      | 0      | 0      | 0    |
      | 4       | directus_users           | 2      | 0      | 0      | 0      | 0    |
      | 4       | geometry_columns         | 0      | 0      | 0      | 0      | 1    |
      | 4       | information_schema       | 1      | 0      | 0      | 0      | 0    |
      | 4       | pg_constraint            | 1      | 0      | 0      | 0      | 0    |
      | 4       | pg_index                 | 2      | 0      | 0      | 0      | 0    |
      | 4       | pg_proc                  | 1      | 0      | 0      | 0      | 0    |

  Scenario: an OpenID user's group maps their role, a later login keeps it
    Then these requests get these responses:
      | request                      | response                                   |
      | register: mockopenid         | code: 200                                  |+
      | profile:                     |                                            |
      |   sub: lin-openid            |                                            |
      |   email: lin@sso.example.com |                                            |
      |   given_name: Lin            |                                            |
      |   family_name: Hua           |                                            |
      |   groups: [staff]            |                                            |
      | method: GET                  | code: 200                                  |+
      | path: /users                 | body:                                      |
      | query:                       |   data:                                    |
      |   fields:                    |   - role: >-                               |
      |     - role                   |       5b3e8f0a-9c41-4d6e-8a2f-1c7d3e9b6a04 |
      |   filter:                    |                                            |
      |     identities:              |                                            |
      |       value:                 |                                            |
      |         _eq: lin-openid      |                                            |
      | login: mockopenid            | code: 200                                  |+
      | profile:                     |                                            |
      |   sub: lin-openid            |                                            |
      |   email: lin@sso.example.com |                                            |
      |   given_name: Lin            |                                            |
      |   family_name: Hua           |                                            |
      |   groups: [auditors]         |                                            |
      | method: GET                  | code: 200                                  |+
      | path: /users                 | body:                                      |
      | query:                       |   data:                                    |
      |   fields:                    |   - role: >-                               |
      |     - role                   |       5b3e8f0a-9c41-4d6e-8a2f-1c7d3e9b6a04 |
      |   filter:                    |                                            |
      |     identities:              |                                            |
      |       value:                 |                                            |
      |         _eq: lin-openid      |                                            |
    And on postgres the requests ran these statements:
      | request | table                    | select | insert | update | delete | with |
      | 1       | directus_access          | 2      | 0      | 0      | 0      | 0    |
      | 1       | directus_activity        | 0      | 1      | 0      | 0      | 0    |
      | 1       | directus_roles           | 1      | 0      | 0      | 0      | 0    |
      | 1       | directus_sessions        | 0      | 1      | 0      | 1      | 0    |
      | 1       | directus_settings        | 2      | 0      | 0      | 0      | 0    |
      | 1       | directus_user_identities | 3      | 1      | 1      | 0      | 0    |
      | 1       | directus_users           | 1      | 1      | 1      | 0      | 0    |
      | 2       | directus_users           | 2      | 0      | 0      | 0      | 0    |
      | 3       | directus_access          | 3      | 0      | 0      | 0      | 0    |
      | 3       | directus_activity        | 0      | 1      | 0      | 0      | 0    |
      | 3       | directus_roles           | 2      | 0      | 0      | 0      | 0    |
      | 3       | directus_sessions        | 0      | 1      | 0      | 1      | 0    |
      | 3       | directus_settings        | 1      | 0      | 0      | 0      | 0    |
      | 3       | directus_user_identities | 3      | 0      | 2      | 0      | 0    |
      | 3       | directus_users           | 2      | 0      | 2      | 0      | 0    |
      | 4       | directus_access          | 2      | 0      | 0      | 0      | 0    |
      | 4       | directus_collections     | 1      | 0      | 0      | 0      | 0    |
      | 4       | directus_fields          | 1      | 0      | 0      | 0      | 0    |
      | 4       | directus_relations       | 1      | 0      | 0      | 0      | 0    |
      | 4       | directus_roles           | 1      | 0      | 0      | 0      | 0    |
      | 4       | directus_users           | 2      | 0      | 0      | 0      | 0    |
      | 4       | geometry_columns         | 0      | 0      | 0      | 0      | 1    |
      | 4       | information_schema       | 1      | 0      | 0      | 0      | 0    |
      | 4       | pg_constraint            | 1      | 0      | 0      | 0      | 0    |
      | 4       | pg_index                 | 2      | 0      | 0      | 0      | 0    |
      | 4       | pg_proc                  | 1      | 0      | 0      | 0      | 0    |

  Scenario: a login of a subject no account holds creates no user
    Then these requests get these responses:
      | request                      | response                                 |
      | login: mockoauth             | code: 401                                |+
      | profile:                     | body:                                    |
      |   sub: eve-oauth             |   errors:                                |
      |   email: eve@sso.example.com |     - message: Invalid user credentials. |
      | method: GET                  | code: 200                                |+
      | path: /users                 | body:                                    |
      | query:                       |   data: []                               |
      |   fields:                    |                                          |
      |     - id                     |                                          |
      |   filter:                    |                                          |
      |     identities:              |                                          |
      |       value:                 |                                          |
      |         _eq: eve-oauth       |                                          |

  Scenario: a register outside the email filter creates no user (point 2 A)
    Then these requests get these responses:
      | request                                   | response          |
      | method: PATCH                             | code: 200         |+
      | path: /settings                           |                   |
      | payload:                                  |                   |
      |   public_registration_email_filter:       |                   |
      |     email:                                |                   |
      |       _ends_with: '@corp.sso.example.com' |                   |
      | register: mockopenid                      | code: 403         |+
      | profile:                                  | body:             |
      |   sub: eve-filtered-openid                |   errors:         |
      |   email: eve-filtered@sso.example.com     |     - message: >- |
      |   email_verified: true                    |         Invalid   |
      |                                           |         payload   |
      | method: GET                               | code: 200         |+
      | path: /users                              | body:             |
      | query:                                    |   data: []        |
      |   fields:                                 |                   |
      |     - id                                  |                   |
      |   filter:                                 |                   |
      |     identities:                           |                   |
      |       value:                              |                   |
      |         _eq: eve-filtered-openid          |                   |
      | method: PATCH                             | code: 200         |+
      | path: /settings                           |                   |
      | payload:                                  |                   |
      |   public_registration_email_filter: null  |                   |

  Scenario: an OAuth2 login fails when the provider knows another client_id
    Then these requests get these responses:
      | request                     | response                                 |
      | login: mockoauth            | code: 503                                |+
      | profile:                    | body:                                    |
      |   sub: eve-client-oauth     |   errors:                                |
      | registered_client:          |     - message: >-                        |
      |   client_id: another-client |         Service "oauth2" is unavailable. |
      |                             |         Service returned unexpected      |
      |                             |         response: Unknown client.        |
      |                             |       extensions:                        |
      |                             |         code: SERVICE_UNAVAILABLE        |

  Scenario: an OpenID login fails when the provider knows another client_secret
    Then these requests get these responses:
      | request                         | response                                 |
      | login: mockopenid               | code: 503                                |+
      | profile:                        | body:                                    |
      |   sub: eve-secret-openid        |   errors:                                |
      | registered_client:              |     - message: >-                        |
      |   client_secret: rotated-secret |         Service "openid" is unavailable. |
      |                                 |         Service returned unexpected      |
      |                                 |         response: Client authentication  |
      |                                 |         failed.                          |
      |                                 |       extensions:                        |
      |                                 |         code: SERVICE_UNAVAILABLE        |

  Scenario: an OAuth2 login is sent back when the provider knows another redirect_uri
    Then these requests get these responses:
      | request                                      | response                   |
      | login: mockoauth                             | code: 302                  |+
      | profile:                                     | headers:                   |
      |   sub: eve-redirect-oauth                    |   location: ./?prompt=true |
      | registered_client:                           |                            |
      |   redirect_uris:                             |                            |
      |     - https://elsewhere.example.com/callback |                            |

  Scenario: a register while public registration is closed creates no user
    Then these requests get these responses:
      | request                       | response                                       |
      | method: PATCH                 | code: 200                                      |+
      | path: /settings               |                                                |
      | payload:                      |                                                |
      |   public_registration: false  |                                                |
      | register: mockoauth           | code: 403                                      |+
      | profile:                      | body:                                          |
      |   sub: eve-closed-oauth       |   errors:                                      |
      |                               |     - message: Public registration is disabled |
      |                               |       extensions:                              |
      |                               |         code: FORBIDDEN                        |
      | method: GET                   | code: 200                                      |+
      | path: /users                  | body:                                          |
      | query:                        |   data: []                                     |
      |   fields:                     |                                                |
      |     - id                      |                                                |
      |   filter:                     |                                                |
      |     identities:               |                                                |
      |       value:                  |                                                |
      |         _eq: eve-closed-oauth |                                                |
      | method: PATCH                 | code: 200                                      |+
      | path: /settings               |                                                |
      | payload:                      |                                                |
      |   public_registration: true   |                                                |

  Scenario: a provider whose ALLOW_PUBLIC_REGISTRATION is false registers no user
    Then these requests get these responses:
      | request                     | response                                       |
      | register: mockclosed        | code: 403                                      |+
      | profile:                    | body:                                          |
      |   sub: eve-flag-oauth       |   errors:                                      |
      |                             |     - message: Public registration is disabled |
      |                             |       extensions:                              |
      |                             |         code: FORBIDDEN                        |
      | method: GET                 | code: 200                                      |+
      | path: /users                | body:                                          |
      | query:                      |   data: []                                     |
      |   fields:                   |                                                |
      |     - id                    |                                                |
      |   filter:                   |                                                |
      |     identities:             |                                                |
      |       value:                |                                                |
      |         _eq: eve-flag-oauth |                                                |

  Scenario: a callback without the flow cookie it signed is sent back to log in
    Then these requests get these responses:
      | request             | response                                                |
      | register: mockoauth | code: 302                                               |+
      | profile:            | headers:                                                |
      |   sub: eve-cookie   |   location: >-                                          |
      | flow_cookie: forged |     <user_login_url>?reason=INVALID_CREDENTIALS         |
      | register: mockoauth | code: 302                                               |+
      | profile:            | headers:                                                |
      |   sub: eve-cookie   |   location: >-                                          |
      | flow_cookie: ''     |     <user_login_url>?reason=INVALID_CREDENTIALS         |
