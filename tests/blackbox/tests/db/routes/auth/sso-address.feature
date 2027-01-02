Feature: An SSO login brings the address its provider verified

  - The instance trusts two providers the file starts, both telling a verified
    address in `email_verified`. `mockopenid` ("Mock OpenID") refuses a login
    without one, the default; `mockoauth` ("Mock OAuth",
    REQUIRE_VERIFIED_EMAIL false) lets it in with no address (181 A). Both
    rules hold for the login of an account they know (181.1 A, 181.2 A).
  - A `login: <provider>` row walks the code flow from `/auth/login/<provider>`,
    a `register: <provider>` row from `/users/register/<provider>`, the provider
    answering `profile`. `remember_proof: name` keeps the `proof` of
    the row's error, `remember: name` the id of the account a request creates:
    `<name>` stands for it afterwards. A `<name>` in a Given's rows is a uuid
    of its own.
  - An address is on one account only. Verified there, the login joins that
    account (173.2.1 A). Unverified there, the person logs in to that account
    (`/users/emails/verify-proven`) or takes the address to a new one
    (`/users/register/proven-address`): 173.1 A. Unless it is the account's
    contact address: the login proves what the reset mail would, it joins the
    account, its password and its sessions go (469 A), its static token and
    its other addresses too (472 A); TFA or another login keeps the proof
    (471 A).
  - The login proving the address names its proof in a cookie, and
    verify-proven asks it: a row's `browser: name` runs in a browser of its
    own, a row naming none in the browser of the others (452 A).
  - An account with TFA sends its OTP beside its password (462 A):
    `!totp <secret>` stands for the one its authenticator app shows now.
  - `/auth-events` keeps what happened to an address, last first here: an admin
    finds the account that lost it by `from_user`.
  - Any other row is a request as the admin.

  Scenario: an address its provider did not verify is refused by default
    Then these requests get these responses:
      | request                          | response                                 |
      | register: mockopenid             | code: 403                                |+
      | profile:                         | body:                                    |
      |   sub: ana-address-openid        |   errors:                                |
      |   email: ana@address.example.com |   - message: >-                          |
      |   email_verified: false          |       Mock OpenID doesn't vouch for      |
      |                                  |       "ana@address.example.com". Log     |
      |                                  |       in with an external provider that  |
      |                                  |       verified your email (Mock OAuth)   |
      |                                  |       or with a password, please.        |
      |                                  |     extensions:                          |
      |                                  |       code: ADDRESS_NOT_VOUCHED          |
      | register: mockopenid             | code: 403                                |+
      | profile:                         | body:                                    |
      |   sub: ana-address-openid        |   errors:                                |
      |                                  |   - message: >-                          |
      |                                  |       Mock OpenID sent no email address. |
      |                                  |       Add one in Mock OpenID and verify  |
      |                                  |       it, then log in again.             |
      |                                  |     extensions:                          |
      |                                  |       code: ADDRESS_NOT_PROVIDED         |
      | method: GET                      | code: 200                                |+
      | path: /users                     | body:                                    |
      | query:                           |   data: []                               |
      |   fields:                        |                                          |
      |     - id                         |                                          |
      |   filter:                        |                                          |
      |     identities:                  |                                          |
      |       value:                     |                                          |
      |         _eq: ana-address-openid  |                                          |

  Scenario: with REQUIRE_VERIFIED_EMAIL false the account has no address
    Then these requests get these responses:
      | request                          | response                          |
      | register: mockoauth              | code: 200                         |+
      | profile:                         |                                   |
      |   sub: ben-address-oauth         |                                   |
      |   email: ben@address.example.com |                                   |
      |   email_verified: false          |                                   |
      | method: GET                      | code: 200                         |+
      | path: /users                     | body:                             |
      | query:                           |   data:                           |
      |   fields:                        |   - emails: []                    |
      |     - emails.address             |     identities:                   |
      |     - emails.identities.kind     |     - kind: mockoauth             |
      |     - identities.kind            |     primary_identifier: >-        |
      |     - primary_identifier         |       mockoauth:ben-address-oauth |
      |   filter:                        |                                   |
      |     identities:                  |                                   |
      |       value:                     |                                   |
      |         _eq: ben-address-oauth   |                                   |

  Scenario: a login joins the account that verified its address
    Given the rows of directus_users:
      | id    | first_name         |
      | <cam> | Cam of sso-address |
    And the rows of directus_user_emails:
      | id          | user  | address                 | contact |
      | <cam-email> | <cam> | cam@address.example.com | true    |
    And the rows of directus_user_identities:
      | id          | user  | kind      | value       | email       |
      | <cam-proof> | <cam> | mail-link | <cam-email> | <cam-email> |
    Then these requests get these responses:
      | request                                | response                               |
      | login: mockopenid                      | code: 200                              |+
      | profile:                               |                                        |
      |   sub: cam-address-openid              |                                        |
      |   email: cam@address.example.com       |                                        |
      |   email_verified: true                 |                                        |
      | method: GET                            | code: 200                              |+
      | path: /users/<cam>                     | body:                                  |
      | query:                                 |   data:                                |
      |   fields:                              |     emails:                            |
      |     - emails.address                   |     - address: cam@address.example.com |
      |     - emails.identities.kind           |       identities:                      |
      |     - identities.kind                  |       - kind: mail-link                |
      |     - identities.value                 |       - kind: mockopenid               |
      |   deep:                                |     identities:                        |
      |     emails:                            |     - kind: mail-link                  |
      |       identities:                      |     - kind: mockopenid                 |
      |         _sort: kind                    |       value: cam-address-openid        |
      |     identities:                        |                                        |
      |       _sort: kind                      |                                        |
      | method: GET                            | code: 200                              |+
      | path: /auth-events                     | body:                                  |
      | query:                                 |   data:                                |
      |   fields: [event, from_user]           |   - event: identity_link               |
      |   sort: -id                            |     from_user: null                    |
      |   limit: 1                             |                                        |
      |   filter:                              |                                        |
      |     address:                           |                                        |
      |       _eq: >-                          |                                        |
      |         cam@address.example.com        |                                        |

  Scenario: the account holding the address unverified logs in to keep it
    # Not its contact address: a reset would mail another inbox (469 C)
    Then these requests get these responses:
      | request                                | response                               |
      | method: POST                           | code: 200                              |+
      | path: /users                           |                                        |
      | payload:                               |                                        |
      |   first_name: Dan of sso-address       |                                        |
      |   password: held-pass                  |                                        |
      |   emails:                              |                                        |
      |     - address: dan@contact.example.com |                                        |
      |       contact: true                    |                                        |
      |     - address: dan@address.example.com |                                        |
      | remember: dan                          |                                        |
      | login: mockopenid                      | code: 409                              |+
      | profile:                               | body:                                  |
      |   sub: dan-address-openid              |   errors:                              |
      |   email: dan@address.example.com       |   - message: >-                        |
      |   email_verified: true                 |       "dan@address.example.com" is on  |
      | remember_proof: dan_proof              |       another account. Log in to it to |
      |                                        |       add Mock OpenID there, or open a |
      |                                        |       new account.                     |
      |                                        |     extensions:                        |
      |                                        |       code: ADDRESS_ON_OTHER_ACCOUNT   |
      |                                        |       providers: [email]               |
      | method: POST                           | code: 401                              |+
      | path: /users/emails/verify-proven      | body:                                  |
      | payload:                               |   errors:                              |
      |   proof: <dan_proof>                   |   - message: Invalid user credentials. |
      |   password: wrong-pass                 |                                        |
      | method: POST                           | code: 204                              |+
      | path: /users/emails/verify-proven      |                                        |
      | payload:                               |                                        |
      |   proof: <dan_proof>                   |                                        |
      |   password: held-pass                  |                                        |
      | login: mockopenid                      | code: 200                              |+
      | profile:                               |                                        |
      |   sub: dan-address-openid              |                                        |
      |   email: dan@address.example.com       |                                        |
      |   email_verified: true                 |                                        |
      | method: GET                            | code: 200                              |+
      | path: /users/<dan>                     | body:                                  |
      | query:                                 |   data:                                |
      |   fields:                              |     emails:                            |
      |     - emails.address                   |     - address: dan@address.example.com |
      |     - emails.identities.kind           |       identities:                      |
      |     - identities.kind                  |       - kind: mockopenid               |
      |     - identities.value                 |     identities:                        |
      |   deep:                                |     - kind: mockopenid                 |
      |     emails:                            |       value: dan-address-openid        |
      |       _filter:                         |                                        |
      |         contact:                       |                                        |
      |           _eq: false                   |                                        |
      | method: GET                            | code: 200                              |+
      | path: /auth-events                     | body:                                  |
      | query:                                 |   data:                                |
      |   fields: [event, from_user]           |   - event: identity_link               |
      |   sort: -id                            |     from_user: null                    |
      |   limit: 2                             |   - event: address_claim               |
      |   filter:                              |     from_user: <dan>                   |
      |     address:                           |                                        |
      |       _eq: >-                          |                                        |
      |         dan@address.example.com        |                                        |

  Scenario: a new account takes the address, the old one keeps the rest
    # Not its contact address: a reset would mail another inbox (469 C)
    Then these requests get these responses:
      | request                                | response                               |
      | method: POST                           | code: 200                              |+
      | path: /users                           |                                        |
      | payload:                               |                                        |
      |   first_name: Ira of sso-address       |                                        |
      |   password: held-pass                  |                                        |
      |   emails:                              |                                        |
      |     - address: ira@contact.example.com |                                        |
      |       contact: true                    |                                        |
      |     - address: ira@address.example.com |                                        |
      | remember: ira                          |                                        |
      | register: mockopenid                   | code: 409                              |+
      | profile:                               | body:                                  |
      |   sub: ira-address-openid              |   errors:                              |
      |   email: ira@address.example.com       |   - message: >-                        |
      |   email_verified: true                 |       "ira@address.example.com" is on  |
      | remember_proof: ira_proof              |       another account. Log in to it to |
      |                                        |       add Mock OpenID there, or open a |
      |                                        |       new account.                     |
      |                                        |     extensions:                        |
      |                                        |       code: ADDRESS_ON_OTHER_ACCOUNT   |
      |                                        |       providers: [email]               |
      | method: POST                           | code: 200                              |+
      | path: /users/register/proven-address   |                                        |
      | payload:                               |                                        |
      |   proof: <ira_proof>                   |                                        |
      | method: GET                            | code: 200                              |+
      | path: /users/<ira>                     | body:                                  |
      | query:                                 |   data:                                |
      |   fields:                              |     emails:                            |
      |     - emails.address                   |     - address: ira@contact.example.com |
      |     - emails.identities.kind           |       identities: []                   |
      |     - identities.kind                  |     identities: []                     |
      |     - identities.value                 |                                        |
      | method: GET                            | code: 200                              |+
      | path: /users                           | body:                                  |
      | query:                                 |   data:                                |
      |   fields:                              |   - emails:                            |
      |     - emails.address                   |     - address: ira@address.example.com |
      |     - emails.identities.kind           |       identities:                      |
      |     - identities.kind                  |       - kind: mockopenid               |
      |     - primary_identifier               |     identities:                        |
      |   filter:                              |     - kind: mockopenid                 |
      |     identities:                        |     primary_identifier: >-             |
      |       value:                           |       ira@address.example.com          |
      |         _eq: ira-address-openid        |                                        |
      | method: GET                            | code: 200                              |+
      | path: /auth-events                     | body:                                  |
      | query:                                 |   data:                                |
      |   fields: [event, from_user]           |   - event: address_take_back           |
      |   sort: -id                            |     from_user: <ira>                   |
      |   limit: 3                             |   - event: address_register            |
      |   filter:                              |     from_user: null                    |
      |     address:                           |   - event: address_claim               |
      |       _eq: >-                          |     from_user: <ira>                   |
      |         ira@address.example.com        |                                        |
      | method: POST                           | code: 401                              |+
      | path: /users/emails/verify-proven      | body:                                  |
      | payload:                               |   errors:                              |
      |   proof: <ira_proof>                   |   - message: Invalid user credentials. |
      |   password: held-pass                  |                                        |

  Scenario: a known identity's login with an address unverified is refused
    Then these requests get these responses:
      | request                          | response                                |
      | register: mockopenid             | code: 200                               |+
      | profile:                         |                                         |
      |   sub: kim-address-openid        |                                         |
      |   email: kim@address.example.com |                                         |
      |   email_verified: true           |                                         |
      | login: mockopenid                | code: 403                               |+
      | profile:                         | body:                                   |
      |   sub: kim-address-openid        |   errors:                               |
      |   email: kim@address.example.com |   - message: >-                         |
      |   email_verified: false          |       Mock OpenID doesn't vouch for     |
      |                                  |       "kim@address.example.com". Log    |
      |                                  |       in with an external provider that |
      |                                  |       verified your email (Mock OAuth)  |
      |                                  |       or with a password, please.       |
      |                                  |     extensions:                         |
      |                                  |       code: ADDRESS_NOT_VOUCHED         |

  Scenario: with REQUIRE_VERIFIED_EMAIL false a login writes no unverified address
    Then these requests get these responses:
      | request                          | response              |
      | register: mockoauth              | code: 200             |+
      | profile:                         |                       |
      |   sub: lea-address-oauth         |                       |
      | login: mockoauth                 | code: 200             |+
      | profile:                         |                       |
      |   sub: lea-address-oauth         |                       |
      |   email: lea@address.example.com |                       |
      |   email_verified: false          |                       |
      | method: GET                      | code: 200             |+
      | path: /users                     | body:                 |
      | query:                           |   data:               |
      |   fields:                        |   - emails: []        |
      |     - emails.address             |     identities:       |
      |     - identities.kind            |     - kind: mockoauth |
      |   filter:                        |                       |
      |     identities:                  |                       |
      |       value:                     |                       |
      |         _eq: lea-address-oauth   |                       |

  Scenario: a login renaming the contact address flags the new one contact
    # 239.1 A: the identity leaves the old address, which keeps no proof
    Then these requests get these responses:
      | request                          | response                               |
      | register: mockopenid             | code: 200                              |+
      | profile:                         |                                        |
      |   sub: mia-address-openid        |                                        |
      |   email: mia@address.example.com |                                        |
      |   email_verified: true           |                                        |
      | login: mockopenid                | code: 200                              |+
      | profile:                         |                                        |
      |   sub: mia-address-openid        |                                        |
      |   email: mia@renamed.example.com |                                        |
      |   email_verified: true           |                                        |
      | method: GET                      | code: 200                              |+
      | path: /users                     | body:                                  |
      | query:                           |   data:                                |
      |   fields:                        |   - emails:                            |
      |     - emails.address             |     - address: mia@address.example.com |
      |     - emails.contact             |       contact: false                   |
      |     - emails.identities.kind     |       identities: []                   |
      |   deep:                          |     - address: mia@renamed.example.com |
      |     emails:                      |       contact: true                    |
      |       _sort: address             |       identities:                      |
      |   filter:                        |       - kind: mockopenid               |
      |     identities:                  |                                        |
      |       value:                     |                                        |
      |         _eq: mia-address-openid  |                                        |

  Scenario: a login renaming an address the account did not flag keeps the contact
    # 239.1 A: noa's flag stays on the address noa picked
    Given the rows of directus_users:
      | id    | first_name         |
      | <noa> | Noa of sso-address |
    And the rows of directus_user_emails:
      | id          | user  | address                 | contact |
      | <noa-home>  | <noa> | noa@home.example.com    | true    |
      | <noa-email> | <noa> | noa@address.example.com | false   |
    And the rows of directus_user_identities:
      | id               | user  | kind      | value       | email       |
      | <noa-home-proof> | <noa> | mail-link | <noa-home>  | <noa-home>  |
      | <noa-proof>      | <noa> | mail-link | <noa-email> | <noa-email> |
    Then these requests get these responses:
      | request                                | response                               |
      | login: mockopenid                      | code: 200                              |+
      | profile:                               |                                        |
      |   sub: noa-address-openid              |                                        |
      |   email: noa@address.example.com       |                                        |
      |   email_verified: true                 |                                        |
      | login: mockopenid                      | code: 200                              |+
      | profile:                               |                                        |
      |   sub: noa-address-openid              |                                        |
      |   email: noa@renamed.example.com       |                                        |
      |   email_verified: true                 |                                        |
      | method: GET                            | code: 200                              |+
      | path: /users/<noa>                     | body:                                  |
      | query:                                 |   data:                                |
      |   fields:                              |     emails:                            |
      |     - emails.address                   |     - address: noa@address.example.com |
      |     - emails.contact                   |       contact: false                   |
      |   deep:                                |     - address: noa@home.example.com    |
      |     emails:                            |       contact: true                    |
      |       _sort: address                   |     - address: noa@renamed.example.com |
      |                                        |       contact: false                   |

  Scenario: the providers able to vouch an address are offered to prove it
    # 227 A: the password provider vouches none
    Then these requests get these responses:
      | request                                  | response                                   |
      | method: GET                              | code: 200                                  |+
      | path: /users/me/emails/proving-providers | body:                                      |
      | query:                                   |   data: [mockoauth, mockopenid]            |
      |   address: oda@address.example.com       |                                            |
      | method: GET                              | code: 400                                  |+
      | path: /users/me/emails/proving-providers | body:                                      |
      | query:                                   |   errors:                                  |
      |   address: oda                           |   - message: >-                            |
      |                                          |       Invalid payload. "address" must be a |
      |                                          |       valid email.                         |

  Scenario: a register proving a verified address joins the account holding it
    Given the rows of directus_users:
      | id    |
      | <pat> |
    And the rows of directus_user_emails:
      | id          | user  | address                 | contact |
      | <pat-email> | <pat> | pat@address.example.com | true    |
    And the rows of directus_user_identities:
      | id          | user  | kind      | value       | email       |
      | <pat-proof> | <pat> | mail-link | <pat-email> | <pat-email> |
    Then these requests get these responses:
      | request                          | response                   |
      | register: mockopenid             | code: 200                  |+
      | profile:                         |                            |
      |   sub: pat-address-openid        |                            |
      |   email: pat@address.example.com |                            |
      |   email_verified: true           |                            |
      | method: GET                      | code: 200                  |+
      | path: /users                     | body:                      |
      | query:                           |   data:                    |
      |   fields:                        |     - id: <pat>            |
      |     - id                         |       identities:          |
      |     - identities.kind            |         - kind: mail-link  |
      |   filter:                        |         - kind: mockopenid |
      |     identities:                  |                            |
      |       value:                     |                            |
      |         _eq: pat-address-openid  |                            |
      |   deep:                          |                            |
      |     identities:                  |                            |
      |       _sort: kind                |                            |

  Scenario: a login leaves the address another account verified where it is
    Given the rows of directus_users:
      | id    |
      | <quy> |
      | <rex> |
    And the rows of directus_user_emails:
      | id          | user  | address                 | contact |
      | <rex-email> | <rex> | rex@address.example.com | true    |
    And the rows of directus_user_identities:
      | id          | user  | kind       | value              | email       |
      | <quy-login> | <quy> | mockopenid | quy-address-openid |             |
      | <rex-proof> | <rex> | mail-link  | <rex-email>        | <rex-email> |
    Then these requests get these responses:
      | request                          | response                                   |
      | login: mockopenid                | code: 200                                  |+
      | profile:                         |                                            |
      |   sub: quy-address-openid        |                                            |
      |   email: rex@address.example.com |                                            |
      |   email_verified: true           |                                            |
      | method: GET                      | code: 200                                  |+
      | path: /users                     | body:                                      |
      | query:                           |   data:                                    |
      |   fields:                        |     - id: <rex>                            |
      |     - id                         |       emails:                              |
      |     - emails.address             |         - address: rex@address.example.com |
      |     - identities.kind            |       identities:                          |
      |   filter:                        |         - kind: mail-link                  |
      |     id:                          |     - id: <quy>                            |
      |       _in: [<quy>, <rex>]        |       emails: []                           |
      |   sort: emails.address           |       identities:                          |
      |                                  |         - kind: mockopenid                 |

  Scenario: a proof is spent only in the browser that got it (452 A)
    # Rex's login proves an address sia holds unverified, Rex sends sia the
    # proof: sia's password in sia's browser joins Rex's login to no account
    Given the rows of directus_users:
      | id    | password                                                              |
      | <sia> | $argon2id$v=19$m=1024,p=1,t=1$BcPsdrIsNpFpkpLtDh95FA$PyzvmEPs65/hmc0s |
    And the rows of directus_user_emails:
      | id          | user  | address                 | contact |
      | <sia-first> | <sia> | sia@contact.example.com | true    |
      | <sia-email> | <sia> | sia@address.example.com | false   |
    Then these requests get these responses:
      | request                           | response                         |
      | login: mockopenid                 | code: 409                        |+
      | profile:                          | body:                            |
      |   sub: rex-address-openid         |   errors:                        |
      |   email: sia@address.example.com  |   - extensions:                  |
      |   email_verified: true            |       code: >-                   |
      | remember_proof: rex_proof         |         ADDRESS_ON_OTHER_ACCOUNT |
      | method: POST                      | code: 403                        |+
      | path: /users/emails/verify-proven | body:                            |
      | browser: sia                      |   errors:                        |
      | payload:                          |     - message: >-                |
      |   proof: <rex_proof>              |         This proof was opened in |
      |   password: first-password        |         another browser. Log in  |
      |                                   |         with Mock OpenID again   |
      |                                   |         from this one.           |
      |                                   |       extensions:                |
      |                                   |         code: >-                 |
      |                                   |           PROOF_OF_OTHER_BROWSER |
      |                                   |         provider: Mock OpenID    |
      | method: GET                       | code: 200                        |+
      | path: /users/<sia>                | body:                            |
      | query:                            |   data:                          |
      |   fields:                         |     identities: []               |
      |     - identities.kind             |                                  |
      |     - identities.value            |                                  |
      |   deep:                           |                                  |
      |     identities:                   |                                  |
      |       _filter:                    |                                  |
      |         kind:                     |                                  |
      |           _eq: mockopenid         |                                  |

  Scenario: a new account takes the address only in the browser of the proof (463 A)
    # Rex's login proves an address uma holds unverified, Rex sends uma the
    # proof: a register in uma's browser takes no address from uma
    Given the rows of directus_users:
      | id    |
      | <uma> |
    And the rows of directus_user_emails:
      | id          | user  | address                 | contact |
      | <uma-first> | <uma> | uma@contact.example.com | true    |
      | <uma-email> | <uma> | uma@address.example.com | false   |
    Then these requests get these responses:
      | request                              | response                         |
      | login: mockopenid                    | code: 409                        |+
      | profile:                             | body:                            |
      |   sub: rex-uma-address-openid        |   errors:                        |
      |   email: uma@address.example.com     |   - extensions:                  |
      |   email_verified: true               |       code: >-                   |
      | remember_proof: rex_uma_proof        |         ADDRESS_ON_OTHER_ACCOUNT |
      | method: POST                         | code: 403                        |+
      | path: /users/register/proven-address | body:                            |
      | browser: uma                         |   errors:                        |
      | payload:                             |     - message: >-                |
      |   proof: <rex_uma_proof>             |         This proof was opened in |
      |                                      |         another browser. Log in  |
      |                                      |         with Mock OpenID again   |
      |                                      |         from this one.           |
      |                                      |       extensions:                |
      |                                      |         code: >-                 |
      |                                      |           PROOF_OF_OTHER_BROWSER |
      |                                      |         provider: Mock OpenID    |
      | method: GET                          | code: 200                        |+
      | path: /users/<uma>                   | body:                            |
      | query:                               |   data:                          |
      |   fields: [emails.address]           |     emails:                      |
      |   deep:                              |     - address: >-                |
      |     emails:                          |         uma@address.example.com  |
      |       _filter:                       |                                  |
      |         contact:                     |                                  |
      |           _eq: false                 |                                  |

  Scenario: an account with TFA keeps its address with its OTP too (462 A)
    # Its contact address too: the provider's word gets past no OTP (469 A)
    Given the rows of directus_users:
      | id    | password                                      | tfa_secret       |
      | <tea> | $argon2id$v=19$m=8,p=1,t=1$c2FsdC1hZGE$SfMMLg | JBSWY3DPEHPK3PXP |
    And the rows of directus_user_emails:
      | id          | user  | address                 | contact |
      | <tea-email> | <tea> | tea@address.example.com | true    |
    Then these requests get these responses:
      | request                           | response                         |
      | login: mockopenid                 | code: 409                        |+
      | profile:                          | body:                            |
      |   sub: tea-address-openid         |   errors:                        |
      |   email: tea@address.example.com  |   - extensions:                  |
      |   email_verified: true            |       code: >-                   |
      | remember_proof: tea_proof         |         ADDRESS_ON_OTHER_ACCOUNT |
      | method: POST                      | code: 401                        |+
      | path: /users/emails/verify-proven | body:                            |
      | payload:                          |   errors:                        |
      |   proof: <tea_proof>              |     - message: Invalid user OTP. |
      |   password: first-password        |       extensions:                |
      |                                   |         code: INVALID_OTP        |
      | method: POST                      | code: 204                        |+
      | path: /users/emails/verify-proven |                                  |
      | payload:                          |                                  |
      |   proof: <tea_proof>              |                                  |
      |   password: first-password        |                                  |
      |   otp: !totp JBSWY3DPEHPK3PXP     |                                  |

  Scenario: a login on the contact address unverified acts as its reset (469 A)
    # The login proves the inbox the reset mail would reach: whoever set the
    # password keeps neither it nor a session
    Given the rows of directus_users:
      | id    | password                                      |
      | <eve> | $argon2id$v=19$m=8,p=1,t=1$c2FsdC1hZGE$SfMMLg |
    And the rows of directus_user_emails:
      | id          | user  | address                 | contact |
      | <eve-email> | <eve> | eve@address.example.com | true    |
    And the rows of directus_sessions:
      | token         | user  | login_id    | expires              |
      | <eve-session> | <eve> | <eve-login> | 2100-01-01T00:00:00Z |
    Then these requests get these responses:
      | request                           | response                               |
      | method: POST                      | code: 200                              |+
      | path: /auth/refresh               |                                        |
      | payload:                          |                                        |
      |   refresh_token: <eve-session>    |                                        |
      |   mode: json                      |                                        |
      | remember_session: eve_refreshed   |                                        |
      | login: mockopenid                 | code: 200                              |+
      | profile:                          |                                        |
      |   sub: eve-address-openid         |                                        |
      |   email: eve@address.example.com  |                                        |
      |   email_verified: true            |                                        |
      | method: POST                      | code: 401                              |+
      | path: /auth/refresh               | body:                                  |
      | payload:                          |   errors:                              |
      |   refresh_token: <eve_refreshed>  |   - message: Invalid user credentials. |
      |   mode: json                      |                                        |
      | method: POST                      | code: 401                              |+
      | path: /auth/login/email           | body:                                  |
      | payload:                          |   errors:                              |
      |   email: eve@address.example.com  |   - message: Invalid user credentials. |
      |   password: first-password        |                                        |
      | method: GET                       | code: 200                              |+
      | path: /users/<eve>                | body:                                  |
      | query:                            |   data:                                |
      |   fields:                         |     emails:                            |
      |     - emails.address              |     - address: eve@address.example.com |
      |     - emails.identities.kind      |       identities:                      |
      |                                   |       - kind: mockopenid               |
      | method: GET                       | code: 200                              |+
      | path: /auth-events                | body:                                  |
      | query:                            |   data:                                |
      |   fields: [event, to_user]        |   - event: identity_link               |
      |   sort: -id                       |     to_user: <eve>                     |
      |   limit: 1                        |                                        |
      |   filter:                         |                                        |
      |     address:                      |                                        |
      |       _eq: >-                     |                                        |
      |         eve@address.example.com   |                                        |

  Scenario: a login on the contact address of an unverified account activates it
    # The account waited for the link of its sign-up mail (469 A)
    Given the rows of directus_users:
      | id    | status     | password                                      |
      | <fay> | unverified | $argon2id$v=19$m=8,p=1,t=1$c2FsdC1hZGE$SfMMLg |
    And the rows of directus_user_emails:
      | id          | user  | address                 | contact |
      | <fay-email> | <fay> | fay@address.example.com | true    |
    Then these requests get these responses:
      | request                          | response                |
      | login: mockopenid                | code: 200               |+
      | profile:                         |                         |
      |   sub: fay-address-openid        |                         |
      |   email: fay@address.example.com |                         |
      |   email_verified: true           |                         |
      | method: GET                      | code: 200               |+
      | path: /users/<fay>               | body:                   |
      | query:                           |   data:                 |
      |   fields: [status, password]     |     status: active      |
      |                                  |     password: null      |

  Scenario: a login on the contact address keeps the proof beside another login
    # The reset would let the account's other login go first (173.3 A): the
    # contact address joins nothing without the account's password (471 A)
    Given the rows of directus_users:
      | id    | password                                      |
      | <gus> | $argon2id$v=19$m=8,p=1,t=1$c2FsdC1hZGE$SfMMLg |
    And the rows of directus_user_emails:
      | id          | user  | address                 | contact |
      | <gus-email> | <gus> | gus@address.example.com | true    |
    And the rows of directus_user_identities:
      | id          | user  | kind      | value             | email |
      | <gus-login> | <gus> | mockoauth | gus-address-oauth |       |
    Then these requests get these responses:
      | request                          | response                         |
      | login: mockopenid                | code: 409                        |+
      | profile:                         | body:                            |
      |   sub: gus-address-openid        |   errors:                        |
      |   email: gus@address.example.com |   - extensions:                  |
      |   email_verified: true           |       code: >-                   |
      |                                  |         ADDRESS_ON_OTHER_ACCOUNT |
      | method: GET                      | code: 200                        |+
      | path: /users/<gus>               | body:                            |
      | query:                           |   data:                          |
      |   fields: [identities.kind]      |     identities:                  |
      |                                  |     - kind: mockoauth            |

  Scenario: a login on the contact address drops what a reset drops (472 A)
    # The password, the static token and the other addresses go (325 A)
    Given the rows of directus_users:
      | id    | token            | password                                      |
      | <hal> | hal-static-token | $argon2id$v=19$m=8,p=1,t=1$c2FsdC1hZGE$SfMMLg |
    And the rows of directus_user_emails:
      | id          | user  | address                 | contact |
      | <hal-email> | <hal> | hal@address.example.com | true    |
      | <hal-other> | <hal> | hal@other.example.com   | false   |
    Then these requests get these responses:
      | request                          | response                        |
      | login: mockopenid                | code: 200                       |+
      | profile:                         |                                 |
      |   sub: hal-address-openid        |                                 |
      |   email: hal@address.example.com |                                 |
      |   email_verified: true           |                                 |
      | method: GET                      | code: 200                       |+
      | path: /users/<hal>               | body:                           |
      | query:                           |   data:                         |
      |   fields:                        |     password: null              |
      |     - password                   |     token: null                 |
      |     - token                      |     emails:                     |
      |     - emails.address             |     - address: >-               |
      |                                  |         hal@address.example.com |
