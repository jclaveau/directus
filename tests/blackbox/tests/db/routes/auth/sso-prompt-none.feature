Feature: A login may ask its provider for no screen (92 A)

  - The instance trusts the `mockoauth` (OAuth2) and `mockopenid` (OpenID)
    identity providers the file starts. A `register: <provider>` row walks
    the code flow from `/users/register/<provider>`, a `login: <provider>`
    row from `/auth/login/<provider>`, a `link: <provider>` row from
    `/users/me/identities/<provider>`, a `reauthenticate: <provider>` row
    from `/auth/reauthenticate/<provider>`, the provider answering `profile`.
  - `start_query` is the start's query as it is sent, `prompt` its
    `?prompt=`, `redirect` its `?redirect=`. `authorize_query` is the query
    Directus sent the browser to the provider with.
  - `authorize_error` is the `error` the provider sends the browser back
    with in place of a code, as one asked for no screen answers
    `login_required` to a browser logged in to none of its accounts.

  Scenario: prompt=none and login_hint reach the provider
    Then these requests get these responses:
      | request                             | response               |
      | register: mockoauth                 | code: 200              |+
      | profile:                            |                        |
      |   sub: ana-prompt-oauth             |                        |
      | login: mockoauth                    | code: 200              |+
      | start_query: >-                     | authorize_query:       |
      |   prompt=none&login_hint=ana%40x.io |   prompt: none         |
      | profile:                            |   login_hint: ana@x.io |
      |   sub: ana-prompt-oauth             |                        |
      | register: mockopenid                | code: 200              |+
      | profile:                            |                        |
      |   sub: ana-prompt-openid            |                        |
      | login: mockopenid                   | code: 200              |+
      | start_query: >-                     | authorize_query:       |
      |   prompt=none&login_hint=ana%40x.io |   prompt: none         |
      | profile:                            |   login_hint: ana@x.io |
      |   sub: ana-prompt-openid            |                        |

  Scenario: any other prompt value is refused by name
    Then these requests get these responses:
      | request           | response                                  |
      | login: mockoauth  | code: 400                                 |+
      | prompt: login     | body:                                     |
      | profile: {}       |   errors:                                 |
      |                   |     - message: >-                         |
      |                   |         Invalid payload. Prompt "login"   |
      |                   |         isn't one a login can ask.        |
      |                   |       extensions:                         |
      |                   |         code: INVALID_PAYLOAD             |
      | login: mockopenid | code: 400                                 |+
      | prompt: consent   | body:                                     |
      | profile: {}       |   errors:                                 |
      |                   |     - message: >-                         |
      |                   |         Invalid payload. Prompt "consent" |
      |                   |         isn't one a login can ask.        |
      |                   |       extensions:                         |
      |                   |         code: INVALID_PAYLOAD             |

  Scenario: a login_required answer starts the login again without prompt, once
    # the second start is the first's restart: it asks no prompt, so its
    # login_required fails the login
    Then these requests get these responses:
      | request                         | response                                    |
      | login: mockoauth                | code: 302                                   |+
      | prompt: none                    | headers:                                    |
      | redirect: /login?sso=mockoauth  |   location: >-                              |
      | authorize_error: login_required |     ./?redirect=%2Flogin%3Fsso%3Dmockoauth  |
      | login: mockoauth                | code: 302                                   |+
      | redirect: /login?sso=mockoauth  | headers:                                    |
      |                                 |   location: >-                              |
      | authorize_error: login_required |     /login?reason=INVALID_CREDENTIALS       |
      | login: mockopenid               | code: 302                                   |+
      | prompt: none                    | headers:                                    |
      | redirect: /login?sso=mockopenid |   location: >-                              |
      | authorize_error: login_required |     ./?redirect=%2Flogin%3Fsso%3Dmockopenid |
      | login: mockopenid               | code: 302                                   |+
      | redirect: /login?sso=mockopenid | headers:                                    |
      |                                 |   location: >-                              |
      | authorize_error: login_required |     /login?reason=INVALID_CREDENTIALS       |

  Scenario: a link or a reauthenticate start refuses prompt=none (1 A)
    # both ask their provider a fresh login, which no screen can give
    Then these requests get these responses:
      | request                    | response                                    |
      | link: mockoauth            | code: 400                                   |+
      | prompt: none               | body:                                       |
      | profile: {}                |   errors:                                   |
      |                            |     - message: >-                           |
      |                            |         Invalid payload. Prompt "none"      |
      |                            |         isn't one a link can ask.           |
      |                            |       extensions:                           |
      |                            |         code: INVALID_PAYLOAD               |
      | reauthenticate: mockopenid | code: 400                                   |+
      | prompt: none               | body:                                       |
      | profile: {}                |   errors:                                   |
      |                            |     - message: >-                           |
      |                            |         Invalid payload. Prompt "none"      |
      |                            |         isn't one a reauthenticate can ask. |
      |                            |       extensions:                           |
      |                            |         code: INVALID_PAYLOAD               |

  Scenario: the restart keeps the login hint (3 A)
    Then these requests get these responses:
      | request                          | response                                     |
      | login: mockoauth                 | code: 302                                    |+
      | prompt: none                     | headers:                                     |
      | start_query: login_hint=a%40x.io |   location: >-                               |
      | redirect: /login                 |     ./?redirect=%2Flogin&login_hint=a%40x.io |
      | authorize_error: login_required  |                                              |
      | login: mockopenid                | code: 302                                    |+
      | prompt: none                     | headers:                                     |
      | start_query: login_hint=a%40x.io |   location: >-                               |
      | redirect: /login                 |     ./?redirect=%2Flogin&login_hint=a%40x.io |
      | authorize_error: login_required  |                                              |
