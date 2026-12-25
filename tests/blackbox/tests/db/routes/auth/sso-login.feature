Feature: An SSO register creates the user, a later login updates it

  - The instance trusts two identity providers the file starts on ports of
    their own: `mockoauth` speaks OAuth2, `mockopenid` speaks OpenID and signs
    an `id_token`. Both sync the user's profile on every login.
  - A `login: <provider>` row walks the code flow, the provider answering
    `profile`, and its `/userinfo` `userinfo` when given (454 A);
    `remember_session: name` keeps the Directus refresh token it got, which
    `<name>` stands for afterwards. A `register: <provider>` row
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
      |     - emails.identities.kind     |     - address: grace@sso.example.com       |
      |     - first_name                 |       identities:                          |
      |     - last_name                  |       - kind: mockopenid                   |
      |     - role                       |     first_name: Grace                      |
      |   filter:                        |     last_name: Hopper                      |
      |     identities:                  |     role: >-                               |
      |       value:                     |       d70c0943-5b55-4c5d-a613-f539a27a57f5 |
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
      |     - emails.identities.kind     |     - address: grace@sso.example.com       |
      |     - first_name                 |       identities:                          |
      |     - last_name                  |       - kind: mockopenid                   |
      |     - role                       |     first_name: Amazing                    |
      |   filter:                        |     last_name: Grace                       |
      |     identities:                  |     role: >-                               |
      |       value:                     |       d70c0943-5b55-4c5d-a613-f539a27a57f5 |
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
      | 1       | directus_access          | 1      | 0      | 0      | 0      | 0    |
      | 1       | directus_activity        | 0      | 1      | 0      | 0      | 0    |
      | 1       | directus_sessions        | 0      | 1      | 0      | 1      | 0    |
      | 1       | directus_settings        | 2      | 0      | 0      | 0      | 0    |
      | 1       | directus_user_identities | 3      | 1      | 1      | 0      | 0    |
      | 1       | directus_users           | 1      | 1      | 1      | 0      | 0    |
      | 2       | directus_users           | 2      | 0      | 0      | 0      | 0    |
      | 3       | directus_activity        | 0      | 1      | 0      | 0      | 0    |
      | 3       | directus_sessions        | 0      | 1      | 0      | 1      | 0    |
      | 3       | directus_settings        | 1      | 0      | 0      | 0      | 0    |
      | 3       | directus_user_identities | 2      | 0      | 2      | 0      | 0    |
      | 3       | directus_users           | 1      | 0      | 2      | 0      | 0    |
      | 4       | directus_users           | 2      | 0      | 0      | 0      | 0    |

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
      | 1       | directus_access          | 1      | 0      | 0      | 0      | 0    |
      | 1       | directus_activity        | 0      | 1      | 0      | 0      | 0    |
      | 1       | directus_sessions        | 0      | 1      | 0      | 1      | 0    |
      | 1       | directus_settings        | 2      | 0      | 0      | 0      | 0    |
      | 1       | directus_user_identities | 3      | 1      | 1      | 0      | 0    |
      | 1       | directus_users           | 1      | 1      | 1      | 0      | 0    |
      | 2       | directus_users           | 2      | 0      | 0      | 0      | 0    |
      | 3       | directus_activity        | 0      | 1      | 0      | 0      | 0    |
      | 3       | directus_sessions        | 0      | 1      | 0      | 1      | 0    |
      | 3       | directus_settings        | 1      | 0      | 0      | 0      | 0    |
      | 3       | directus_user_identities | 2      | 0      | 2      | 0      | 0    |
      | 3       | directus_users           | 1      | 0      | 2      | 0      | 0    |
      | 4       | directus_users           | 2      | 0      | 0      | 0      | 0    |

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

  Scenario: an OpenID userinfo of another subject refuses the register (454 A)
    Then these requests get these responses:
      | request                       | response                      |
      | register: mockopenid          | code: 401                     |+
      | profile:                      | body:                         |
      |   sub: sol-openid             |   errors:                     |
      | userinfo:                     |     - extensions:             |
      |   sub: tom-openid             |         code: >-              |
      |   email: tom@sso.example.com  |           INVALID_CREDENTIALS |
      |   email_verified: true        |                               |
      | method: GET                   | code: 200                     |+
      | path: /users                  | body:                         |
      | query:                        |   data: []                    |
      |   fields:                     |                               |
      |     - id                      |                               |
      |   filter:                     |                               |
      |     identities:               |                               |
      |       value:                  |                               |
      |         _eq: sol-openid       |                               |

  Scenario: an OpenID userinfo is asked with a Bearer token, whatever its type (466 A)
    Then these requests get these responses:
      | request                      | response  |
      | register: mockopenid         | code: 200 |+
      | profile:                     |           |
      |   sub: ana-openid            |           |
      |   email: ana@sso.example.com |           |
      |   email_verified: true       |           |
      | token_type: N_A              |           |
      | login: mockopenid            | code: 200 |+
      | profile:                     |           |
      |   sub: ana-openid            |           |
      |   email: ana@sso.example.com |           |
      |   email_verified: true       |           |
      | token_type: N_A              |           |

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

  Scenario: a login is sent to no page out of its redirect allow list
    Then these requests get these responses:
      | request                                | response                               |
      | login: mockoauth                       | code: 400                              |+
      | redirect: https://other.example.com/in | body:                                  |
      | profile:                               |   errors:                              |
      |   sub: eve-allowlist-oauth             |     - message: >-                      |
      |                                        |         Invalid payload.               |
      |                                        |         URL                            |
      |                                        |         "https://other.example.com/in" |
      |                                        |         can't be used to               |
      |                                        |         redirect after                 |
      |                                        |         login.                         |

  Scenario: a login opens the kind of session its provider's MODE asks
    # `mocksession` sets no MODE: the browser's session is its cookie
    Then these requests get these responses:
      | request                  | response                          |
      | register: mocksession    | code: 302                         |+
      | redirect: /admin/content | headers:                          |
      | profile:                 |   location: /admin/content        |
      |   sub: mia-session       | cookies: [directus_session_token] |
      | register: mockoauth      | code: 302                         |+
      | redirect: /admin/content | headers:                          |
      | profile:                 |   location: /admin/content        |
      |   sub: mia-oauth         | cookies: [directus_refresh_token] |
      | login: mockoauth         | code: 200                         |+
      | profile:                 | cookies: []                       |
      |   sub: mia-oauth         |                                   |

  Scenario: a provider may post its answer, and the login keeps the browser's name
    Then these requests get these responses:
      | request                                | response                              |
      | register: mockopenid                   | code: 200                             |+
      | callback_method: POST                  |                                       |
      | headers:                               |                                       |
      |   User-Agent: sso-login browser        |                                       |
      |   Origin: https://ned.example.com      |                                       |
      | profile:                               |                                       |
      |   sub: ned-openid                      |                                       |
      | method: GET                            | code: 200                             |+
      | path: /activity                        | body:                                 |
      | query:                                 |   data:                               |
      |   fields: [action, user_agent, origin] |     - action: login                   |
      |   sort: -id                            |       user_agent: sso-login browser   |
      |   limit: 1                             |       origin: https://ned.example.com |
      |   filter:                              |                                       |
      |     user_agent:                        |                                       |
      |       _eq: sso-login browser           |                                       |

  Scenario: a refused code restarts the login towards the page it asked
    Then these requests get these responses:
      | request                        | response                                   |
      | login: mockoauth               | code: 302                                  |+
      | code: never-issued             | headers:                                   |
      | redirect: /admin               |   location: >-                             |
      | profile:                       |     ./?redirect=%2Fadmin&prompt=true       |
      |   sub: eve-restart-oauth       |                                            |
      | login: mockoauth               | code: 302                                  |+
      | code: never-issued             | headers:                                   |
      | prompt: true                   |   location: >-                             |
      | redirect: /admin/content?tab=1 |     /admin/content?reason=INVALID_TOKEN    |
      | profile:                       |                                            |
      |   sub: eve-restart-oauth       |                                            |
      | login: mockoauth               | code: 403                                  |+
      | code: never-issued             | body:                                      |
      | prompt: true                   |   errors:                                  |
      | profile:                       |     - message: Invalid token.              |
      |   sub: eve-restart-oauth       |                                            |

  Scenario: a refused code restarts the login towards the query of its page too
    Then these requests get these responses:
      | request                 | response                                           |
      | login: mockoauth        | code: 302                                          |+
      | code: never-issued      | headers:                                           |
      | redirect: /app?a=1&b=2  |   location: >-                                     |
      | profile:                |     ./?redirect=%2Fapp%3Fa%3D1%26b%3D2&prompt=true |
      |   sub: kit-query-oauth  |                                                    |
      | login: mockopenid       | code: 302                                          |+
      | code: never-issued      | headers:                                           |
      | redirect: /app?a=1&b=2  |   location: >-                                     |
      | profile:                |     ./?redirect=%2Fapp%3Fa%3D1%26b%3D2&prompt=true |
      |   sub: kit-query-openid |                                                    |

  Scenario: a restarted login lands on its page, query included
    # `start_query` is the one of the restart's Location, sent as it is
    Then these requests get these responses:
      | request                                       | response                      |
      | register: mockoauth                           | code: 200                     |+
      | profile:                                      |                               |
      |   sub: kit-query-oauth                        |                               |
      | login: mockoauth                              | code: 302                     |+
      | start_query: >-                               | headers:                      |
      |   redirect=%2Fapp%3Fa%3D1%26b%3D2&prompt=true |   location: /app?a=1&b=2      |
      | profile:                                      |                               |
      |   sub: kit-query-oauth                        |                               |
      | login: mockoauth                              | code: 400                     |+
      | start_query: >-                               | body:                         |
      |   redirect=%2F%2Fevil.test%3Fa%3D1%26b%3D2    |   errors:                     |
      | profile: {}                                   |     - message: >-             |
      |                                               |         Invalid payload. URL  |
      |                                               |         "//evil.test?a=1&b=2" |
      |                                               |         can't be used to      |
      |                                               |         redirect after login. |

  Scenario: a register of an identity an account holds opens no other one
    Then these requests get these responses:
      | request             | response                         |
      | register: mockoauth | code: 200                        |+
      | profile:            |                                  |
      |   sub: oli-oauth    |                                  |
      | register: mockoauth | code: 403                        |+
      | profile:            | body:                            |
      |   sub: oli-oauth    |   errors:                        |
      |                     |     - message: Invalid provider. |
      |                     |       extensions:                |
      |                     |         code: INVALID_PROVIDER   |

  Scenario: a login on a held address offers no new account once registers closed
    # 173.1 A: the account holds it unverified, its provider opens no account
    # Not its contact address: a reset would mail another inbox (469 C)
    Given the rows of directus_users:
      | id    |
      | <pam> |
    And the rows of directus_user_emails:
      | id          | user  | address                           | contact |
      | <pam-first> | <pam> | pam-contact@sso-login.example.com | true    |
      | <pam-email> | <pam> | pam@sso-login.example.com         | false   |
    Then these requests get these responses:
      | request                              | response                            |
      | login: mockclosed                    | code: 409                           |+
      | profile:                             | body:                               |
      |   sub: pam-closed                    |   errors:                           |
      |   email: pam@sso-login.example.com   |     - message: >-                   |
      |   email_verified: true               |         "pam@sso-login.example.com" |
      | remember_proof: pam_proof            |         is on another               |
      |                                      |         account. Log in             |
      |                                      |         to it to add                |
      |                                      |         Mockclosed                  |
      |                                      |         there.                      |
      | method: POST                         | code: 403                           |+
      | path: /users/register/proven-address | body:                               |
      | payload:                             |   errors:                           |
      |   proof: <pam_proof>                 |     - message: Invalid payload      |

  Scenario: the app is offered the providers that open a session only
    Then these requests get these responses:
      | request             | response                 |
      | method: GET         | code: 200                |+
      | path: /auth         | body:                    |
      | query:              |   data:                  |
      |   sessionOnly: true |     - name: email        |
      |                     |       protocol: password |
      |                     |     - name: mocksession  |
      |                     |       protocol: oauth2   |
