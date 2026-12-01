Feature: A link adds an identity to an active account only

  - The instance trusts the `mockoauth` (OAuth2) and `mockopenid` (OpenID)
    providers the file starts. A `register: <provider>` row creates the account
    the provider's identity logs in, `remember_token: name` keeping the access
    token it got, which `<name>` stands for afterwards.
  - A `link: <provider>` row walks the code flow from
    `/users/me/identities/<provider>`, `session` sent as the session cookie: the
    callback adds the provider's identity to that session's account.
  - An access token outlives a suspension: the link start reads the account
    from it, the callback refuses an account that is not active (point 38 A),
    with the error a refresh gives a suspended account.
  - Any other row is a request as the admin.

  Scenario: an active account links an OpenID identity
    Then these requests get these responses:
      | request                            | response                |
      | register: mockoauth                | code: 200               |+
      | profile:                           |                         |
      |   sub: fay-oauth                   |                         |
      |   email: fay@sso-link.example.com  |                         |
      | remember_token: fay_token          |                         |
      | link: mockopenid                   | code: 200               |+
      | session: <fay_token>               |                         |
      | profile:                           |                         |
      |   sub: fay-openid                  |                         |
      |   email: fay@sso-link.example.com  |                         |
      | method: GET                        | code: 200               |+
      | path: /users                       | body:                   |
      | query:                             |   data:                 |
      |   fields:                          |   - identities:         |
      |     - identities.kind              |     - kind: mockoauth   |
      |     - identities.value             |       value: fay-oauth  |
      |   filter:                          |     - kind: mockopenid  |
      |     identities:                    |       value: fay-openid |
      |       provider_email:              |                         |
      |         _eq: >-                    |                         |
      |           fay@sso-link.example.com |                         |
      |   deep:                            |                         |
      |     identities:                    |                         |
      |       _sort: kind                  |                         |

  Scenario: a suspended account links no OAuth2 identity
    Then these requests get these responses:
      | request                            | response                     |
      | register: mockopenid               | code: 200                    |+
      | profile:                           |                              |
      |   sub: eve-openid                  |                              |
      |   email: eve@sso-link.example.com  |                              |
      | remember_token: eve_token          |                              |
      | method: PATCH                      | code: 200                    |+
      | path: /users                       |                              |
      | payload:                           |                              |
      |   query:                           |                              |
      |     filter:                        |                              |
      |       identities:                  |                              |
      |         value:                     |                              |
      |           _eq: eve-openid          |                              |
      |   data:                            |                              |
      |     status: suspended              |                              |
      | link: mockoauth                    | code: 401                    |+
      | session: <eve_token>               | body:                        |
      | profile:                           |   errors:                    |
      |   sub: eve-oauth                   |   - message: User suspended. |
      |   email: eve@sso-link.example.com  |     extensions:              |
      |                                    |       code: USER_SUSPENDED   |
      | method: GET                        | code: 200                    |+
      | path: /users                       | body:                        |
      | query:                             |   data:                      |
      |   fields:                          |   - identities:              |
      |     - identities.kind              |     - kind: mockopenid       |
      |     - identities.value             |       value: eve-openid      |
      |   filter:                          |                              |
      |     identities:                    |                              |
      |       provider_email:              |                              |
      |         _eq: >-                    |                              |
      |           eve@sso-link.example.com |                              |
