Feature: A link adds an identity to a logged-in account that proved its user

  - The instance trusts the `mockoauth` (OAuth2) and `mockopenid` (OpenID)
    providers the file starts. A `register: <provider>` row creates the account
    the provider's identity logs in, `remember_session: name` keeping the
    refresh token it got, which `<name>` stands for afterwards.
  - A `link: <provider>` row walks the code flow from
    `/users/me/identities/<provider>`, `session` sent as the refresh-token
    cookie: the callback adds the provider's identity to that session's account,
    and the address when the provider verified it.
  - A link asks a session that proved its user within REAUTHENTICATION_TTL
    (157 A): a `reauthenticate: <provider>` row does, walking the same flow from
    `/auth/reauthenticate/<provider>` with an identity of the account. Only a
    login the provider dates proves it (4 A): `mockopenid` sends `auth_time`
    when asked `max_age`, `mockoauth` never.
  - A suspension ends the account's sessions: its link is refused before the
    provider. A link's `before_callback` is a request as the admin once the
    provider answered: a suspension there leaves the callback to refuse it,
    sending the browser back to the start's `redirect` (38 A).
  - Both providers' PARAMS ask for `prompt=consent`: a flow's
    `authorize_query` is the query Directus sent the browser to the provider
    with, where a link and a reauthenticate ask `prompt=login` (22 A, 14 A).
  - An address is on one account only: a link proving one another account
    verified is refused, naming how that account logs in (180.1 A).
  - A proof survives a refresh of its session between its start and its
    callback: the refreshed token keeps the login it came from (6 A). A
    `before_callback` row's `remember_session` keeps the refreshed token.
  - Any other row is a request as the admin.

  Scenario: an active account links an OAuth2 identity once it proved its user
    Then these requests get these responses:
      | request                           | response                                    |
      | register: mockopenid              | code: 200                                   |+
      | profile:                          |                                             |
      |   sub: fay-openid                 |                                             |
      |   email: fay@sso-link.example.com |                                             |
      | remember_session: fay_session     |                                             |
      | link: mockoauth                   | code: 403                                   |+
      | session: <fay_session>            | body:                                       |
      | profile:                          |   errors:                                   |
      |   sub: fay-oauth                  |   - message: Confirm it is you again first. |
      |                                   |     extensions:                             |
      |                                   |       code: REAUTHENTICATION_REQUIRED       |
      | reauthenticate: mockopenid        | code: 204                                   |+
      | session: <fay_session>            |                                             |
      | profile:                          |                                             |
      |   sub: fay-openid                 |                                             |
      | link: mockoauth                   | code: 200                                   |+
      | session: <fay_session>            |                                             |
      | profile:                          |                                             |
      |   sub: fay-oauth                  |                                             |
      |   email: fay@sso-link.example.com |                                             |
      |   email_verified: true            |                                             |
      | method: GET                       | code: 200                                   |+
      | path: /users                      | body:                                       |
      | query:                            |   data:                                     |
      |   fields:                         |   - emails:                                 |
      |     - emails.address              |     - address: fay@sso-link.example.com     |
      |     - emails.identities.kind      |       identities:                           |
      |     - identities.kind             |       - kind: mockoauth                     |
      |     - identities.value            |     identities:                             |
      |   filter:                         |     - kind: mockoauth                       |
      |     identities:                   |       value: fay-oauth                      |
      |       value:                      |     - kind: mockopenid                      |
      |         _eq: fay-oauth            |       value: fay-openid                     |
      |   deep:                           |                                             |
      |     identities:                   |                                             |
      |       _sort: kind                 |                                             |

  Scenario: a link started on a stale proof sends the browser to its redirect
    # 197 A: the popup lands on the redirect, whose opener asks the proof again
    Then these requests get these responses:
      | request                       | response                                    |
      | register: mockoauth           | code: 200                                   |+
      | profile:                      |                                             |
      |   sub: joy-oauth              |                                             |
      | remember_session: joy_session |                                             |
      | link: mockopenid              | code: 302                                   |+
      | session: <joy_session>        | headers:                                    |
      | redirect: /admin?tab=me       |   location: >-                              |
      | profile:                      |     /admin?reason=REAUTHENTICATION_REQUIRED |
      |   sub: joy-openid             |                                             |

  Scenario: an identity of no account proves no user
    Then these requests get these responses:
      | request                       | response                                    |
      | register: mockoauth           | code: 200                                   |+
      | profile:                      |                                             |
      |   sub: gil-oauth              |                                             |
      | remember_session: gil_session |                                             |
      | reauthenticate: mockopenid    | code: 401                                   |+
      | session: <gil_session>        | body:                                       |
      | profile:                      |   errors:                                   |
      |   sub: eve-stranger-openid    |   - message: Invalid user credentials.      |
      | link: mockopenid              | code: 403                                   |+
      | session: <gil_session>        | body:                                       |
      | profile:                      |   errors:                                   |
      |   sub: eve-stranger-openid    |   - message: Confirm it is you again first. |

  Scenario: a suspended account links no OAuth2 identity
    Then these requests get these responses:
      | request                           | response                           |
      | register: mockopenid              | code: 200                          |+
      | profile:                          |                                    |
      |   sub: eve-link-openid            |                                    |
      |   email: eve@sso-link.example.com |                                    |
      | remember_session: eve_session     |                                    |
      | reauthenticate: mockopenid        | code: 204                          |+
      | session: <eve_session>            |                                    |
      | profile:                          |                                    |
      |   sub: eve-link-openid            |                                    |
      | method: PATCH                     | code: 200                          |+
      | path: /users                      |                                    |
      | payload:                          |                                    |
      |   query:                          |                                    |
      |     filter:                       |                                    |
      |       identities:                 |                                    |
      |         value:                    |                                    |
      |           _eq: eve-link-openid    |                                    |
      |   data:                           |                                    |
      |     status: suspended             |                                    |
      | link: mockoauth                   | code: 403                          |+
      | session: <eve_session>            | body:                              |
      | profile:                          |   errors:                          |
      |   sub: eve-link-oauth             |   - message: >-                    |
      |   email: eve@sso-link.example.com |       Linking an identity requires |
      |                                   |       a logged-in session          |
      | method: GET                       | code: 200                          |+
      | path: /users                      | body:                              |
      | query:                            |   data:                            |
      |   fields:                         |   - identities:                    |
      |     - identities.kind             |     - kind: mockopenid             |
      |     - identities.value            |       value: eve-link-openid       |
      |   filter:                         |                                    |
      |     identities:                   |                                    |
      |       value:                      |                                    |
      |         _eq: eve-link-openid      |                                    |

  Scenario: a link asks the provider for a login whatever its PARAMS ask
    Then these requests get these responses:
      | request                       | response          |
      | register: mockopenid          | code: 200         |+
      | profile:                      | authorize_query:  |
      |   sub: ivy-openid             |   prompt: consent |
      | remember_session: ivy_session |                   |
      | reauthenticate: mockopenid    | code: 204         |+
      | session: <ivy_session>        | authorize_query:  |
      | profile:                      |   prompt: login   |
      |   sub: ivy-openid             |   max_age: '0'    |
      | link: mockoauth               | code: 200         |+
      | session: <ivy_session>        | authorize_query:  |
      | profile:                      |   prompt: login   |
      |   sub: ivy-oauth              |                   |

  Scenario: an account suspended before the link's callback gets no identity
    Then these requests get these responses:
      | request                          | response                               |
      | register: mockopenid             | code: 200                              |+
      | profile:                         |                                        |
      |   sub: hal-link-openid           |                                        |
      | remember_session: hal_session    |                                        |
      | reauthenticate: mockopenid       | code: 204                              |+
      | session: <hal_session>           |                                        |
      | profile:                         |                                        |
      |   sub: hal-link-openid           |                                        |
      | link: mockoauth                  | code: 302                              |+
      | session: <hal_session>           | headers:                               |
      | redirect: /admin/users           |   location: >-                         |
      | profile:                         |     /admin/users?reason=USER_SUSPENDED |
      |   sub: hal-link-oauth            |                                        |
      | before_callback:                 |                                        |
      |   method: PATCH                  |                                        |
      |   path: /users                   |                                        |
      |   payload:                       |                                        |
      |     query:                       |                                        |
      |       filter:                    |                                        |
      |         identities:              |                                        |
      |           value:                 |                                        |
      |             _eq: hal-link-openid |                                        |
      |     data:                        |                                        |
      |       status: suspended          |                                        |
      | method: GET                      | code: 200                              |+
      | path: /users                     | body:                                  |
      | query:                           |   data:                                |
      |   fields:                        |   - identities:                        |
      |     - identities.kind            |     - kind: mockopenid                 |
      |     - identities.value           |       value: hal-link-openid           |
      |   filter:                        |                                        |
      |     identities:                  |                                        |
      |       value:                     |                                        |
      |         _eq: hal-link-openid     |                                        |

  Scenario: a link proving an address another account verified gets no identity
    Then these requests get these responses:
      | request                                | response                             |
      | method: POST                           | code: 200                            |+
      | path: /users                           |                                      |
      | payload:                               |                                      |
      |   first_name: Jo of sso-link           |                                      |
      |   password: held-pass                  |                                      |
      |   emails:                              |                                      |
      |     - address: jo@sso-link.example.com |                                      |
      |       verified: true                   |                                      |
      | register: mockopenid                   | code: 200                            |+
      | profile:                               |                                      |
      |   sub: kit-openid                      |                                      |
      | remember_session: kit_session          |                                      |
      | reauthenticate: mockopenid             | code: 204                            |+
      | session: <kit_session>                 |                                      |
      | profile:                               |                                      |
      |   sub: kit-openid                      |                                      |
      | link: mockoauth                        | code: 409                            |+
      | session: <kit_session>                 | body:                                |
      | profile:                               |   errors:                            |
      |   sub: kit-oauth                       |   - message: >-                      |
      |   email: jo@sso-link.example.com       |       Another account uses           |
      |   email_verified: true                 |       "jo@sso-link.example.com". Log |
      |                                        |       in to it with a password.      |
      |                                        |     extensions:                      |
      |                                        |       code: ADDRESS_ON_OTHER_ACCOUNT |
      | method: GET                            | code: 200                            |+
      | path: /users                           | body:                                |
      | query:                                 |   data:                              |
      |   fields:                              |   - emails: []                       |
      |     - emails.address                   |     identities:                      |
      |     - identities.kind                  |     - kind: mockopenid               |
      |     - identities.value                 |       value: kit-openid              |
      |   filter:                              |                                      |
      |     identities:                        |                                      |
      |       value:                           |                                      |
      |         _eq: kit-openid                |                                      |

  Scenario: an OAuth2 login proves no user, it sends no auth_time (4 A)
    Then these requests get these responses:
      | request                       | response                                    |
      | register: mockoauth           | code: 200                                   |+
      | profile:                      |                                             |
      |   sub: max-oauth              |                                             |
      | remember_session: max_session |                                             |
      | reauthenticate: mockoauth     | code: 403                                   |+
      | session: <max_session>        | body:                                       |
      | profile:                      |   errors:                                   |
      |   sub: max-oauth              |   - message: Confirm it is you again first. |
      |                               |     extensions:                             |
      |                               |       code: REAUTHENTICATION_REQUIRED       |
      | link: mockopenid              | code: 403                                   |+
      | session: <max_session>        | body:                                       |
      | profile:                      |   errors:                                   |
      |   sub: max-openid             |   - message: Confirm it is you again first. |
      |                               |     extensions:                             |
      |                               |       code: REAUTHENTICATION_REQUIRED       |

  Scenario: a session refreshed during the proof keeps it for a link (6 A)
    Then these requests get these responses:
      | request                                  | response  |
      | register: mockopenid                     | code: 200 |+
      | profile:                                 |           |
      |   sub: nia-openid                        |           |
      | remember_session: nia_session            |           |
      | reauthenticate: mockopenid               | code: 204 |+
      | session: <nia_session>                   |           |
      | profile:                                 |           |
      |   sub: nia-openid                        |           |
      | before_callback:                         |           |
      |   method: POST                           |           |
      |   path: /auth/refresh                    |           |
      |   payload:                               |           |
      |     refresh_token: <nia_session>         |           |
      |     mode: json                           |           |
      |   remember_session: nia_refreshed        |           |
      | link: mockoauth                          | code: 200 |+
      | session: <nia_refreshed>                 |           |
      | profile:                                 |           |
      |   sub: nia-oauth                         |           |
