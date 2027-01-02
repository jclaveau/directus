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
  - A link's callback asks the login it started in to have a live session
    still: a logout since its start refuses it (451 A).
  - Both providers' PARAMS ask for `prompt=consent`: a flow's
    `authorize_query` is the query Directus sent the browser to the provider
    with, where a link and a reauthenticate ask `prompt=login` (22 A, 14 A).
  - An address is on one account only: a link proving one another account
    verified is refused, naming how that account logs in (180.1 A).
  - A proof survives a refresh of its session between its start and its
    callback: the refreshed token keeps the login it came from (6 A). A
    `before_callback` row's `remember_session` keeps the refreshed token.
  - `/auth-events` keeps each SSO login added to the account as an
    `identity_link`, with the address it brought or none (431 A).
  - Any other row is a request as the admin, or with the access token
    `as: <name>` gives: a flow's `remember_access: name` row keeps it.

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
    Given the rows of directus_users:
      | id   | password                                                              |
      | <jo> | $argon2id$v=19$m=1024,p=1,t=1$BcPsdrIsNpFpkpLtDh95FA$PyzvmEPs65/hmc0s |
    And the rows of directus_user_emails:
      | id         | user | address                 | contact |
      | <jo-email> | <jo> | jo@sso-link.example.com | true    |
    And the rows of directus_user_identities:
      | id         | user | kind      | value      | email      |
      | <jo-proof> | <jo> | mail-link | <jo-email> | <jo-email> |
    Then these requests get these responses:
      | request                                | response                             |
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

  Scenario: each login an account adds has its event (431 A)
    Given the rows of directus_users:
      | id    | first_name      |
      | <bob> | Bob of sso-link |
    And the rows of directus_user_emails:
      | id         | user  | address               | contact |
      | <bob-mail> | <bob> | held@link.example.com | true    |
    Then these requests get these responses:
      | request                                 | response                             |
      | register: mocksession                   | code: 200                            |+
      | profile:                                |                                      |
      |   sub: lou-session                      |                                      |
      |   email: lou@link.example.com           |                                      |
      |   email_verified: true                  |                                      |
      | remember_session: lou_session           |                                      |
      | remember_access: lou_access             |                                      |
      | reauthenticate: mocksession             | code: 204                            |+
      | session: <lou_session>                  |                                      |
      | profile:                                |                                      |
      |   sub: lou-session                      |                                      |
      | link: mockoauth                         | code: 200                            |+
      | session: <lou_session>                  |                                      |
      | profile:                                |                                      |
      |   sub: lou-same-oauth                   |                                      |
      |   email: lou@link.example.com           |                                      |
      |   email_verified: true                  |                                      |
      | link: mockoauth                         | code: 200                            |+
      | session: <lou_session>                  |                                      |
      | profile:                                |                                      |
      |   sub: lou-free-oauth                   |                                      |
      |   email: free@link.example.com          |                                      |
      |   email_verified: true                  |                                      |
      | link: mockoauth                         | code: 200                            |+
      | session: <lou_session>                  |                                      |
      | profile:                                |                                      |
      |   sub: lou-bare-oauth                   |                                      |
      | link: mockoauth                         | code: 409                            |+
      | session: <lou_session>                  | body:                                |
      | profile:                                |   errors:                            |
      |   sub: lou-held-oauth                   |   - extensions:                      |
      |   email: held@link.example.com          |       code: ADDRESS_ON_OTHER_ACCOUNT |
      |   email_verified: true                  |                                      |
      | remember_proof: lou_proof               |                                      |
      | as: <lou_access>                        | code: 204                            |+
      | method: POST                            |                                      |
      | path: >-                                |                                      |
      |   /users/me/emails/take-back-unverified |                                      |
      | payload:                                |                                      |
      |   proof: <lou_proof>                    |                                      |
      | as: <lou_access>                        | code: 200                            |+
      | method: GET                             |                                      |
      | path: /users/me                         |                                      |
      | remember: lou                           |                                      |
      | method: GET                             | code: 200                            |+
      | path: /auth-events                      | body:                                |
      | query:                                  |   data:                              |
      |   fields: [event, address]              |   - event: address_register          |
      |   sort: id                              |     address: lou@link.example.com    |
      |   filter: >-                            |   - event: identity_link             |
      |     {"_or": [                           |     address: lou@link.example.com    |
      |     {"from_user": {"_eq": "<bob>"}},    |   - event: address_add               |
      |     {"to_user": {"_eq": "<lou>"}}       |     address: free@link.example.com   |
      |     ]}                                  |   - event: identity_link             |
      |                                         |     address: free@link.example.com   |
      |                                         |   - event: identity_link             |
      |                                         |     address: null                    |
      |                                         |   - event: address_claim             |
      |                                         |     address: held@link.example.com   |
      |                                         |   - event: address_take_back         |
      |                                         |     address: held@link.example.com   |
      |                                         |   - event: address_add               |
      |                                         |     address: held@link.example.com   |
      |                                         |   - event: identity_link             |
      |                                         |     address: held@link.example.com   |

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

  Scenario: a link of an identity another account holds is refused
    Then these requests get these responses:
      | request                        | response                                  |
      | register: mockopenid           | code: 200                                 |+
      | profile:                       |                                           |
      |   sub: pia-openid              |                                           |
      | register: mocksession          | code: 200                                 |+
      | profile:                       |                                           |
      |   sub: quin-session            |                                           |
      | remember_session: quin_session |                                           |
      | reauthenticate: mocksession    | code: 204                                 |+
      | session: <quin_session>        |                                           |
      | profile:                       |                                           |
      |   sub: quin-session            |                                           |
      | link: mockopenid               | code: 400                                 |+
      | session: <quin_session>        | body:                                     |
      | profile:                       |   errors:                                 |
      |   sub: pia-openid              |     - message: >-                         |
      |                                |         Value for field                   |
      |                                |         "value" in                        |
      |                                |         collection                        |
      |                                |         "directus_user_identities"        |
      |                                |         has to be                         |
      |                                |         unique.                           |
      | link: mockopenid               | code: 302                                 |+
      | session: <quin_session>        | headers:                                  |
      | redirect: /admin/users         |   location: >-                            |
      | profile:                       |     /admin/users?reason=RECORD_NOT_UNIQUE |
      |   sub: pia-openid              |                                           |
      | method: GET                    | code: 200                                 |+
      | path: /users                   | body:                                     |
      | query:                         |   data:                                   |
      |   fields:                      |     - identities:                         |
      |     - identities.value         |         - value: quin-session             |
      |   filter:                      |                                           |
      |     identities:                |                                           |
      |       value:                   |                                           |
      |         _eq: quin-session      |                                           |

  Scenario: an account takes back the address its link proved from another one
    # 173.1 A: the other account holds it unverified, the link names who takes it
    Given the rows of directus_users:
      | id     |
      | <held> |
    And the rows of directus_user_emails:
      | id           | user   | address              | contact |
      | <held-email> | <held> | ria@link.example.com | true    |
    Then these requests get these responses:
      | request                                     | response                       |
      | register: mocksession                       | code: 200                      |+
      | profile:                                    |                                |
      |   sub: ria-session                          |                                |
      | remember_session: ria_session               |                                |
      | remember_access: ria_access                 |                                |
      | reauthenticate: mocksession                 | code: 204                      |+
      | session: <ria_session>                      |                                |
      | profile:                                    |                                |
      |   sub: ria-session                          |                                |
      | link: mockoauth                             | code: 302                      |+
      | session: <ria_session>                      | headers:                       |
      | redirect: /admin/users                      |   location: "/admin/users\     |
      | profile:                                    |     ?reason=ADDRESS\           |
      |   sub: ria-oauth                            |     _ON_OTHER_ACCOUNT\         |
      |   email: ria@link.example.com               |     #proof=<ria_proof>"        |
      |   email_verified: true                      |                                |
      | remember_proof: ria_proof                   |                                |
      | method: POST                                | code: 403                      |+
      | path: /users/me/emails/take-back-unverified | body:                          |
      | payload:                                    |   errors:                      |
      |   proof: <ria_proof>                        |     - message: >-              |
      |                                             |         Another account        |
      |                                             |         asked to add           |
      |                                             |         "ria@link.example.com" |
      | method: POST                                | code: 204                      |+
      | path: /users/me/emails/take-back-unverified |                                |
      | as: <ria_access>                            |                                |
      | payload:                                    |                                |
      |   proof: <ria_proof>                        |                                |
      | method: GET                                 | code: 200                      |+
      | path: /users                                | body:                          |
      | query:                                      |   data:                        |
      |   fields:                                   |     - emails:                  |
      |     - emails.address                        |         - address: "ria@\      |
      |     - emails.identities.kind                |             link.example.com"  |
      |     - identities.kind                       |           identities:          |
      |     - identities.value                      |             - kind: mockoauth  |
      |   filter:                                   |       identities:              |
      |     emails:                                 |         - kind: mockoauth      |
      |       address:                              |           value: ria-oauth     |
      |         _eq: ria@link.example.com           |         - kind: mocksession    |
      |   deep:                                     |           value: ria-session   |
      |     identities:                             |                                |
      |       _sort: kind                           |                                |
      | method: GET                                 | code: 200                      |+
      | path: /users/<held>                         | body:                          |
      | query:                                      |   data:                        |
      |   fields: emails.address                    |     emails: []                 |

  Scenario: an identity linked again brings the address verified since
    Then these requests get these responses:
      | request                           | response                                    |
      | register: mockopenid              | code: 200                                   |+
      | profile:                          |                                             |
      |   sub: sol-openid                 |                                             |
      | remember_session: sol_session     |                                             |
      | reauthenticate: mockopenid        | code: 302                                   |+
      | session: <sol_session>            | headers:                                    |
      | redirect: /admin/users            |   location: /admin/users                    |
      | profile:                          |                                             |
      |   sub: sol-openid                 |                                             |
      | link: mockoauth                   | code: 302                                   |+
      | session: <sol_session>            | headers:                                    |
      | redirect: /admin/users            |   location: /admin/users                    |
      | profile:                          |                                             |
      |   sub: sol-oauth                  |                                             |
      | link: mockoauth                   | code: 200                                   |+
      | session: <sol_session>            |                                             |
      | profile:                          |                                             |
      |   sub: sol-oauth                  |                                             |
      |   email: sol@sso-link.example.com |                                             |
      |   email_verified: true            |                                             |
      | method: GET                       | code: 200                                   |+
      | path: /users                      | body:                                       |
      | query:                            |   data:                                     |
      |   fields:                         |     - emails:                               |
      |     - emails.address              |         - address: sol@sso-link.example.com |
      |     - identities.value            |       identities:                           |
      |   filter:                         |         - value: sol-oauth                  |
      |     identities:                   |         - value: sol-openid                 |
      |       value:                      |                                             |
      |         _eq: sol-oauth            |                                             |
      |   deep:                           |                                             |
      |     identities:                   |                                             |
      |       _sort: kind                 |                                             |

  Scenario: a provider's login older than REAUTHENTICATION_TTL proves no user
    # 4 A: the provider dates the login, one hour ago here
    Then these requests get these responses:
      | request                       | response                                      |
      | register: mockopenid          | code: 200                                     |+
      | profile:                      |                                               |
      |   sub: tea-openid             |                                               |
      | remember_session: tea_session |                                               |
      | reauthenticate: mockopenid    | code: 401                                     |+
      | session: <tea_session>        | body:                                         |
      | logged_in_ago: 3600           |   errors:                                     |
      | profile:                      |     - message: Invalid user credentials.      |
      |   sub: tea-openid             |                                               |
      | link: mockoauth               | code: 403                                     |+
      | session: <tea_session>        | body:                                         |
      | profile:                      |   errors:                                     |
      |   sub: tea-oauth              |     - message: Confirm it is you again first. |

  Scenario: a session logged out during the proof is not proved
    Then these requests get these responses:
      | request                        | response                                      |
      | register: mockopenid           | code: 200                                     |+
      | profile:                       |                                               |
      |   sub: uma-openid              |                                               |
      | remember_session: uma_login    |                                               |
      | reauthenticate: mockopenid     | code: 403                                     |+
      | session: <uma_login>           | body:                                         |
      | profile:                       |   errors:                                     |
      |   sub: uma-openid              |     - message: Confirm it is you again first. |
      | before_callback:               |                                               |
      |   method: POST                 |                                               |
      |   path: /auth/logout           |                                               |
      |   payload:                     |                                               |
      |     refresh_token: <uma_login> |                                               |
      |     mode: json                 |                                               |
      | link: mockoauth                | code: 403                                     |+
      | session: <uma_login>           | body:                                         |
      | profile:                       |   errors:                                     |
      |   sub: uma-oauth               |     - message: >-                             |
      |                                |         Linking an                            |
      |                                |         identity                              |
      |                                |         requires a                            |
      |                                |         logged-in                             |
      |                                |         session                               |
      | reauthenticate: mockopenid     | code: 403                                     |+
      | session: <uma_login>           | body:                                         |
      | profile:                       |   errors:                                     |
      |   sub: uma-openid              |     - message: >-                             |
      |                                |         Confirming it is                      |
      |                                |         you requires a                        |
      |                                |         logged-in                             |
      |                                |         session                               |

  Scenario: a session logged out during the link gets no identity (451 A)
    Then these requests get these responses:
      | request                          | response                     |
      | register: mockopenid             | code: 200                    |+
      | profile:                         |                              |
      |   sub: ona-openid                |                              |
      | remember_session: ona_session    |                              |
      | reauthenticate: mockopenid       | code: 204                    |+
      | session: <ona_session>           |                              |
      | profile:                         |                              |
      |   sub: ona-openid                |                              |
      | link: mockoauth                  | code: 403                    |+
      | session: <ona_session>           | body:                        |
      | profile:                         |   errors:                    |
      |   sub: ona-oauth                 |     - message: >-            |
      | before_callback:                 |         Linking an identity  |
      |   method: POST                   |         requires a logged-in |
      |   path: /auth/logout             |         session              |
      |   payload:                       |                              |
      |     refresh_token: <ona_session> |                              |
      |     mode: json                   |                              |
      | method: GET                      | code: 200                    |+
      | path: /users                     | body:                        |
      | query:                           |   data:                      |
      |   fields:                        |   - identities:              |
      |     - identities.kind            |     - kind: mockopenid       |
      |     - identities.value           |       value: ona-openid      |
      |   filter:                        |                              |
      |     identities:                  |                              |
      |       value:                     |                              |
      |         _eq: ona-openid          |                              |

  Scenario: a code the provider refuses asks it for another login, once
    Then these requests get these responses:
      | request                       | response                                      |
      | register: mockopenid          | code: 200                                     |+
      | profile:                      |                                               |
      |   sub: val-openid             |                                               |
      | remember_session: val_session |                                               |
      | reauthenticate: mockopenid    | code: 302                                     |+
      | session: <val_session>        | restart_query:                                |
      | code: never-issued            |   prompt: login                               |
      | profile:                      |                                               |
      |   sub: val-openid             |                                               |
      | reauthenticate: mockopenid    | code: 302                                     |+
      | session: <val_session>        | headers:                                      |
      | code: never-issued            |   location: /admin/users?reason=INVALID_TOKEN |
      | prompt: true                  |                                               |
      | redirect: /admin/users        |                                               |
      | profile:                      |                                               |
      |   sub: val-openid             |                                               |
      | reauthenticate: mockopenid    | code: 204                                     |+
      | session: <val_session>        |                                               |
      | profile:                      |                                               |
      |   sub: val-openid             |                                               |
      | link: mockoauth               | code: 302                                     |+
      | session: <val_session>        | restart_query:                                |
      | code: never-issued            |   prompt: login                               |
      | profile:                      |                                               |
      |   sub: val-oauth              |                                               |

  Scenario: the cookie of a flow opens no other flow, nor another provider's
    Then these requests get these responses:
      | request                          | response                         |
      | register: mockopenid             | code: 200                        |+
      | profile:                         |                                  |
      |   sub: wes-openid                |                                  |
      | remember_session: wes_session    |                                  |
      | reauthenticate: mockopenid       | code: 204                        |+
      | session: <wes_session>           |                                  |
      | profile:                         |                                  |
      |   sub: wes-openid                |                                  |
      | remember_flow_cookie: wes_cookie |                                  |
      | login: mockopenid                | code: 302                        |+
      | profile:                         | headers:                         |
      |   sub: wes-openid                |   location: "<user_login_url>\   |
      | flow_cookie: <wes_cookie>        |     ?reason=INVALID_CREDENTIALS" |
      | reauthenticate: mocksession      | code: 302                        |+
      | session: <wes_session>           | headers:                         |
      | profile:                         |   location: "<user_login_url>\   |
      |   sub: wes-openid                |     ?reason=INVALID_CREDENTIALS" |
      | flow_cookie: <wes_cookie>        |                                  |
