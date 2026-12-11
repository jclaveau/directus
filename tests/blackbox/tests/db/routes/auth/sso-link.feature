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
    `/auth/reauthenticate/<provider>` with an identity of the account.
  - A suspension ends the account's sessions: its link is refused before the
    provider.
  - Any other row is a request as the admin.

  Scenario: an active account links an OpenID identity once it proved its user
    Then these requests get these responses:
      | request                           | response                                    |
      | register: mockoauth               | code: 200                                   |+
      | profile:                          |                                             |
      |   sub: fay-oauth                  |                                             |
      |   email: fay@sso-link.example.com |                                             |
      | remember_session: fay_session     |                                             |
      | link: mockopenid                  | code: 403                                   |+
      | session: <fay_session>            | body:                                       |
      | profile:                          |   errors:                                   |
      |   sub: fay-openid                 |   - message: Confirm it is you again first. |
      |                                   |     extensions:                             |
      |                                   |       code: REAUTHENTICATION_REQUIRED       |
      | reauthenticate: mockoauth         | code: 204                                   |+
      | session: <fay_session>            |                                             |
      | profile:                          |                                             |
      |   sub: fay-oauth                  |                                             |
      | link: mockopenid                  | code: 200                                   |+
      | session: <fay_session>            |                                             |
      | profile:                          |                                             |
      |   sub: fay-openid                 |                                             |
      |   email: fay@sso-link.example.com |                                             |
      |   email_verified: true            |                                             |
      | method: GET                       | code: 200                                   |+
      | path: /users                      | body:                                       |
      | query:                            |   data:                                     |
      |   fields:                         |   - emails:                                 |
      |     - emails.address              |     - address: fay@sso-link.example.com     |
      |     - emails.verified             |       verified: true                        |
      |     - identities.kind             |     identities:                             |
      |     - identities.value            |     - kind: mockoauth                       |
      |   filter:                         |       value: fay-oauth                      |
      |     identities:                   |     - kind: mockopenid                      |
      |       value:                      |       value: fay-openid                     |
      |         _eq: fay-oauth            |                                             |
      |   deep:                           |                                             |
      |     identities:                   |                                             |
      |       _sort: kind                 |                                             |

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
