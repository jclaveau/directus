Feature: A visitor registers and verifies the email address

  - Public registration is a setting every user shares: the feature puts the
    registration settings back as it found them once its scenarios ran.
  - Registration is rate limited per IP, so each registration names its own
    `X-Forwarded-For`.
  - `!jwt` signs its claims with the instance's secret, as Directus signs the
    token it mails. The link also needs the account, its session or its
    password (rule 185 A), and clicking it twice succeeds twice (rule 180.1 A).
  - An address a verified account holds is mailed to its holder when a
    registration waits for a link (rule 184.1 A), and refused when it does not
    (rule 184.2 A).
  - A registration event keeps a valid ip, else none: an invalid one would
    refuse a free address and not a held one (303 A).
  - A request authenticates as the admin. `<run>` stands for a value unique to
    the scenario. A response cell states the keys it checks.

  Scenario: a registration is refused while public registration is off
    Given these requests are sent:
      | request                      | response  |
      | method: PATCH                | code: 200 |+
      | path: /settings              |           |
      | payload:                     |           |
      |   public_registration: false |           |
    Then these requests get these responses:
      | request                            | response                                |
      | method: POST                       | code: 400                               |+
      | path: /users/register/email        | body:                                   |
      | headers:                           |   errors:                               |
      |   X-Forwarded-For: 198.51.100.11   |     - message: >-                       |
      | payload:                           |         Invalid payload. URL            |
      |   email: off-<run>@example.com     |         "https://elsewhere.test/verify" |
      |   password: registered-password    |         can't be used to verify         |
      |   verification_url: >-             |         registered users.               |
      |     https://elsewhere.test/verify  |                                         |
      | method: POST                       | code: 403                               |+
      | path: /users/register/email        | body:                                   |
      | headers:                           |   errors:                               |
      |   X-Forwarded-For: 198.51.100.12   |     - message: >-                       |
      | payload:                           |         Public registration is disabled |
      |   email: off-<run>@example.com     |                                         |
      |   password: registered-password    |                                         |
      | method: GET                        | code: 200                               |+
      | path: /users                       | body:                                   |
      | query:                             |   data: []                              |
      |   fields: id                       |                                         |
      |   filter[emails][address][_eq]: >- |                                         |
      |     off-<run>@example.com          |                                         |
    And on postgres the requests ran these statements:
      | request | table             | select | insert | update | delete |
      | 1       | directus_access   | 2      | 0      | 0      | 0      |
      | 1       | directus_users    | 1      | 0      | 0      | 0      |
      | 2       | directus_access   | 2      | 0      | 0      | 0      |
      | 2       | directus_settings | 1      | 0      | 0      | 0      |
      | 2       | directus_users    | 1      | 0      | 0      | 0      |

  Scenario: a registered user is active once the email address is verified
    Given these requests are sent:
      | request                                  | response  |
      | method: PATCH                            | code: 200 |+
      | path: /settings                          |           |
      | payload:                                 |           |
      |   public_registration: true              |           |
      |   public_registration_verify_email: true |           |
      |   public_registration_role: null         |           |
      |   public_registration_email_filter:      |           |
      |     email:                               |           |
      |       _ends_with: '@allowed.example.com' |           |
    Then these requests get these responses:
      | request                                    | response                          |
      | method: POST                               | code: 403                         |+
      | path: /users/register/email                | body:                             |
      | headers:                                   |   errors:                         |
      |   X-Forwarded-For: 198.51.100.13           |     - message: Invalid payload    |
      | payload:                                   |                                   |
      |   email: refused-<run>@example.com         |                                   |
      |   password: registered-password            |                                   |
      | method: POST                               | code: 204                         |+
      | path: /users/register/email                |                                   |
      | headers:                                   |                                   |
      |   X-Forwarded-For: 198.51.100.14           |                                   |
      | payload:                                   |                                   |
      |   email: new-<run>@allowed.example.com     |                                   |
      |   password: registered-password            |                                   |
      |   first_name: first-<run>                  |                                   |
      | method: POST                               | code: 204                         |+
      | path: /users/register/email                |                                   |
      | headers:                                   |                                   |
      |   X-Forwarded-For: 198.51.100.15           |                                   |
      | payload:                                   |                                   |
      |   email: new-<run>@allowed.example.com     |                                   |
      |   password: registered-password            |                                   |
      | method: GET                                | code: 200                         |+
      | path: /users                               | body:                             |
      | query:                                     |   data:                           |
      |   fields: id,status,role                   |     - status: unverified          |
      |   filter[emails][address][_eq]: >-         |       role: null                  |
      |     new-<run>@allowed.example.com          |                                   |
      | remember: registered-user                  |                                   |
      | method: POST                               | code: 400                         |+
      | path: /users/emails/verify                 | body:                             |
      | payload: {}                                |   errors:                         |
      |                                            |     - message: >-                 |
      |                                            |         Invalid payload. "token"  |
      |                                            |         is required.              |
      | method: POST                               | code: 400                         |+
      | path: /users/emails/verify                 | body:                             |
      | payload:                                   |   errors:                         |
      |   token: ''                                |     - message: >-                 |
      |                                            |         Invalid payload. "token"  |
      |                                            |         is not allowed to be      |
      |                                            |         empty.                    |
      | method: POST                               | code: 400                         |+
      | path: /users/emails/verify                 | body:                             |
      | payload:                                   |   errors:                         |
      |   token:                                   |     - message: >-                 |
      |     - first-token                          |         Invalid payload. "token"  |
      |                                            |         must be a string.         |
      | method: POST                               | code: 403                         |+
      | path: /users/emails/verify                 | body:                             |
      | payload:                                   |   errors:                         |
      |   token: !jwt                              |     - message: >-                 |
      |     user: <registered-user>                |         Not an email              |
      |     address: new-<run>@allowed.example.com |         verification token        |
      |     flow: sign-up                          |                                   |
      |     scope: invite                          |                                   |
      |   password: registered-password            |                                   |
      | method: POST                               | code: 403                         |+
      | path: /users/emails/verify                 | body:                             |
      | payload:                                   |   errors:                         |
      |   token: !jwt                              |     - message: >-                 |
      |     user: <registered-user>                |         Log in to the account     |
      |     address: new-<run>@allowed.example.com |         first, with a password.   |
      |     flow: sign-up                          |       extensions:                 |
      |     scope: email-verification              |         code: >-                  |
      |                                            |           ACCOUNT_LOGIN_REQUIRED  |
      |                                            |         providers:                |
      |                                            |           - email                 |
      | method: POST                               | code: 401                         |+
      | path: /users/emails/verify                 | body:                             |
      | payload:                                   |   errors:                         |
      |   token: !jwt                              |     - message: >-                 |
      |     user: <registered-user>                |         Invalid user credentials. |
      |     address: new-<run>@allowed.example.com |                                   |
      |     flow: sign-up                          |                                   |
      |     scope: email-verification              |                                   |
      |   password: wrong-password                 |                                   |
      | method: POST                               | code: 204                         |+
      | path: /users/emails/verify                 |                                   |
      | payload:                                   |                                   |
      |   token: !jwt                              |                                   |
      |     user: <registered-user>                |                                   |
      |     address: new-<run>@allowed.example.com |                                   |
      |     flow: sign-up                          |                                   |
      |     scope: email-verification              |                                   |
      |   password: registered-password            |                                   |
      | method: POST                               | code: 204                         |+
      | path: /users/emails/verify                 |                                   |
      | payload:                                   |                                   |
      |   token: !jwt                              |                                   |
      |     user: <registered-user>                |                                   |
      |     address: new-<run>@allowed.example.com |                                   |
      |     flow: sign-up                          |                                   |
      |     scope: email-verification              |                                   |
      |   password: registered-password            |                                   |
      | method: POST                               | code: 204                         |+
      | path: /users/register/email                |                                   |
      | headers:                                   |                                   |
      |   X-Forwarded-For: 198.51.100.16           |                                   |
      | payload:                                   |                                   |
      |   email: new-<run>@allowed.example.com     |                                   |
      |   password: registered-password            |                                   |
      |   first_name: again-<run>                  |                                   |
      | method: GET                                | code: 200                         |+
      | path: /users                               | body:                             |
      | query:                                     |   data:                           |
      |   fields:                                  |     - status: active              |
      |     - status                               |       first_name: first-<run>     |
      |     - first_name                           |       emails:                     |
      |     - emails.identities.kind               |         - identities:             |
      |   filter[emails][address][_eq]: >-         |             - kind: mail-link     |
      |     new-<run>@allowed.example.com          |                                   |
    And these mails were sent:
      | to                            | mail                                 |
      | new-<run>@allowed.example.com | subject: Verify your email address   |+
      |                               | link: /mail-link-pages/verify-email  |
      | new-<run>@allowed.example.com | subject: You already have an account |+
      |                               | link: /mail-link-pages/login         |
    And on postgres the requests ran these statements:
      | request | table                    | select | insert | update | delete |
      | 1       | directus_access          | 2      | 0      | 0      | 0      |
      | 1       | directus_settings        | 1      | 0      | 0      | 0      |
      | 1       | directus_users           | 1      | 0      | 0      | 0      |
      | 2       | directus_access          | 2      | 0      | 0      | 0      |
      | 2       | directus_auth_events     | 0      | 1      | 0      | 0      |
      | 2       | directus_settings        | 4      | 0      | 0      | 0      |
      | 2       | directus_user_emails     | 3      | 1      | 0      | 0      |
      | 2       | directus_users           | 1      | 1      | 0      | 0      |
      | 3       | directus_access          | 2      | 0      | 0      | 0      |
      | 3       | directus_settings        | 3      | 0      | 0      | 0      |
      | 3       | directus_user_emails     | 1      | 0      | 0      | 0      |
      | 3       | directus_user_identities | 1      | 0      | 0      | 0      |
      | 3       | directus_users           | 2      | 0      | 0      | 0      |
      | 12      | directus_settings        | 1      | 0      | 0      | 0      |
      | 12      | directus_user_emails     | 3      | 0      | 0      | 0      |
      | 12      | directus_user_identities | 1      | 0      | 0      | 0      |
      | 12      | directus_users           | 5      | 0      | 0      | 0      |

  Scenario: a registered user takes the registration role
    Given these requests are sent:
      | request                                         | response  |
      | method: POST                                    | code: 200 |+
      | path: /roles                                    |           |
      | payload:                                        |           |
      |   id: <registration-role>                       |           |
      |   name: registration-<run>                      |           |
      | method: PATCH                                   | code: 200 |+
      | path: /settings                                 |           |
      | payload:                                        |           |
      |   public_registration: true                     |           |
      |   public_registration_verify_email: false       |           |
      |   public_registration_role: <registration-role> |           |
      |   public_registration_email_filter: null        |           |
    Then these requests get these responses:
      | request                            | response                           |
      | method: POST                       | code: 204                          |+
      | path: /users/register/email        |                                    |
      | headers:                           |                                    |
      |   X-Forwarded-For: 198.51.100.40   |                                    |
      | payload:                           |                                    |
      |   email: role-<run>@example.com    |                                    |
      |   password: registered-password    |                                    |
      | method: GET                        | code: 200                          |+
      | path: /users                       | body:                              |
      | query:                             |   data:                            |
      |   fields: status,role              |     - status: active               |
      |   filter[emails][address][_eq]: >- |       role: <registration-role>    |
      |     role-<run>@example.com         |                                    |
      | method: POST                       | code: 400                          |+
      | path: /users/register/email        | body:                              |
      | headers:                           |   errors:                          |
      |   X-Forwarded-For: 198.51.100.43   |     - message: >-                  |
      | payload:                           |         Value for field "address"  |
      |   email: ROLE-<run>@example.com    |         in collection              |
      |   password: registered-password    |         "directus_user_emails" has |
      |                                    |         to be unique.              |
    And on postgres the requests ran these statements:
      | request | table                | select | insert | update | delete |
      | 1       | directus_access      | 2      | 0      | 0      | 0      |
      | 1       | directus_auth_events | 0      | 1      | 0      | 0      |
      | 1       | directus_settings    | 3      | 0      | 0      | 0      |
      | 1       | directus_user_emails | 3      | 1      | 0      | 0      |
      | 1       | directus_users       | 1      | 1      | 0      | 0      |
      | 2       | directus_users       | 2      | 0      | 0      | 0      |

  Scenario: an ip that is no address refuses no registration (303 A)
    Given these requests are sent:
      | request                                  | response  |
      | method: PATCH                            | code: 200 |+
      | path: /settings                          |           |
      | payload:                                 |           |
      |   public_registration: true              |           |
      |   public_registration_verify_email: true |           |
      |   public_registration_role: null         |           |
      |   public_registration_email_filter: null |           |
    And the rows of directus_users:
      | id    | status |
      | <own> | active |
    And the rows of directus_user_emails:
      | id     | user  | address                | contact |
      | <held> | <own> | held-<run>@example.com | true    |
    And the rows of directus_user_identities:
      | id      | user  | kind      | value  | email  |
      | <proof> | <own> | mail-link | <held> | <held> |
    Then these requests get these responses:
      | request                            | response                      |
      | method: POST                       | code: 204                     |+
      | path: /users/register/email        |                               |
      | headers:                           |                               |
      |   X-Forwarded-For: >-              |                               |
      |     a-sixty-character-value-which  |                               |
      |     is-no-valid-ip-of-any-client-x |                               |
      | payload:                           |                               |
      |   email: free-<run>@example.com    |                               |
      |   password: registered-password    |                               |
      | method: POST                       | code: 204                     |+
      | path: /users/register/email        |                               |
      | headers:                           |                               |
      |   X-Forwarded-For: >-              |                               |
      |     a-sixty-character-value-which  |                               |
      |     is-no-valid-ip-of-any-client-x |                               |
      | payload:                           |                               |
      |   email: held-<run>@example.com    |                               |
      |   password: registered-password    |                               |
      | method: POST                       | code: 204                     |+
      | path: /users/register/email        |                               |
      | headers:                           |                               |
      |   X-Forwarded-For: foo             |                               |
      | payload:                           |                               |
      |   email: text-<run>@example.com    |                               |
      |   password: registered-password    |                               |
      | method: GET                        | code: 200                     |+
      | path: /auth-events                 | body:                         |
      | query:                             |   data:                       |
      |   fields: event,ip                 |     - event: address_register |
      |   filter[address][_eq]: >-         |       ip: null                |
      |     text-<run>@example.com         |                               |

  Scenario: the holder of an account without a login resets its password (320 A)
    Given these requests are sent:
      | request                                  | response  |
      | method: PATCH                            | code: 200 |+
      | path: /settings                          |           |
      | payload:                                 |           |
      |   public_registration: true              |           |
      |   public_registration_verify_email: true |           |
      |   public_registration_role: null         |           |
      |   public_registration_email_filter: null |           |
    And the rows of directus_users:
      | id    | status | password |
      | <own> | active | null     |
    And the rows of directus_user_emails:
      | id     | user  | address                    | contact |
      | <held> | <own> | no-login-<run>@example.com | true    |
    And the rows of directus_user_identities:
      | id      | user  | kind      | value  | email  |
      | <proof> | <own> | mail-link | <held> | <held> |
    Then these requests get these responses:
      | request                             | response  |
      | method: POST                        | code: 204 |+
      | path: /users/register/email         |           |
      | headers:                            |           |
      |   X-Forwarded-For: 198.51.100.45    |           |
      | payload:                            |           |
      |   email: no-login-<run>@example.com |           |
      |   password: registered-password     |           |
    And these mails were sent:
      | to                         | mail                                  |
      | no-login-<run>@example.com | subject: You already have an account  |+
      |                            | link: /mail-link-pages/reset-password |

  Scenario: the providers name the registration the setting opens (point 12 A)
    Given these requests are sent:
      | request                     | response  |
      | method: PATCH               | code: 200 |+
      | path: /settings             |           |
      | payload:                    |           |
      |   public_registration: true |           |
    Then these requests get these responses:
      | request                      | response                             |
      | method: GET                  | code: 200                            |+
      | path: /server/info           | body:                                |
      |                              |   data:                              |
      |                              |     project:                         |
      |                              |       public_registration: true      |
      | method: GET                  | code: 200                            |+
      | path: /auth                  | body:                                |
      |                              |   data:                              |
      |                              |     - name: email                    |
      |                              |       allowPublicRegistration: true  |
      |                              |     - name: saml                     |
      |                              |       allowPublicRegistration: true  |
      | method: PATCH                | code: 200                            |+
      | path: /settings              |                                      |
      | payload:                     |                                      |
      |   public_registration: false |                                      |
      | method: GET                  | code: 200                            |+
      | path: /auth                  | body:                                |
      |                              |   data:                              |
      |                              |     - name: email                    |
      |                              |       allowPublicRegistration: false |
      |                              |     - name: saml                     |
      |                              |       allowPublicRegistration: false |

  Scenario: graphql registers a user and verifies the address as REST does
    Given these requests are sent:
      | request                                  | response  |
      | method: PATCH                            | code: 200 |+
      | path: /settings                          |           |
      | payload:                                 |           |
      |   public_registration: true              |           |
      |   public_registration_verify_email: true |           |
      |   public_registration_role: null         |           |
      |   public_registration_email_filter: null |           |
    Then these requests get these responses:
      | request                                  | response                        |
      | method: POST                             | code: 200                       |+
      | path: /graphql/system                    | body:                           |
      | headers:                                 |   data:                         |
      |   X-Forwarded-For: 198.51.100.44         |     users_register: true        |
      | payload:                                 |                                 |
      |   query: >-                              |                                 |
      |     mutation { users_register(           |                                 |
      |     email: "graphql-<run>@example.com",  |                                 |
      |     password: "registered-password") }   |                                 |
      | method: GET                              | code: 200                       |+
      | path: /users                             | body:                           |
      | query:                                   |   data:                         |
      |   fields: id,status                      |     - status: unverified        |
      |   filter[emails][address][_eq]: >-       |                                 |
      |     graphql-<run>@example.com            |                                 |
      | remember: graphql-user                   |                                 |
      | method: POST                             | code: 200                       |+
      | path: /graphql/system                    | body:                           |
      | payload:                                 |   data:                         |
      |   query: >-                              |     users_register_verify: true |
      |     mutation verify($token: String!) {   |                                 |
      |     users_register_verify(token: $token, |                                 |
      |     password: "registered-password") }   |                                 |
      |   variables:                             |                                 |
      |     token: !jwt                          |                                 |
      |       user: <graphql-user>               |                                 |
      |       address: graphql-<run>@example.com |                                 |
      |       flow: sign-up                      |                                 |
      |       scope: email-verification          |                                 |
      | method: GET                              | code: 200                       |+
      | path: /users/<graphql-user>              | body:                           |
      | query:                                   |   data:                         |
      |   fields: status,emails.identities.kind  |     status: active              |
      |                                          |     emails:                     |
      |                                          |       - identities:             |
      |                                          |           - kind: mail-link     |

  # 184.1 A: the answer is the same whoever holds the address
  Scenario: a registration with a password the policy refuses tells nothing of the address
    Given these requests are sent:
      | request                                  | response  |
      | method: PATCH                            | code: 200 |+
      | path: /settings                          |           |
      | payload:                                 |           |
      |   auth_password_policy: /^.{30,}$/       |           |
      |   public_registration: true              |           |
      |   public_registration_verify_email: true |           |
      |   public_registration_email_filter: null |           |
    And the rows of directus_users:
      | id    |
      | <ada> |
    And the rows of directus_user_emails:
      | id     | user  | address               | contact |
      | <held> | <ada> | ada-<run>@example.com | true    |
    And the rows of directus_user_identities:
      | id        | user  | kind      | value  | email  |
      | <clicked> | <ada> | mail-link | <held> | <held> |
    Then these requests get these responses:
      | request                            | response                       |
      | as: public                         | code: 400                      |+
      | method: POST                       | body:                          |
      | path: /users/register/email        |   errors:                      |
      | headers:                           |     - message: >-              |
      |   X-Forwarded-For: 198.51.100.61   |         Validation failed for  |
      | payload:                           |         field "password".      |
      |   email: ada-<run>@example.com     |         Value doesn't have the |
      |   password: too-short              |         correct format.        |
      | as: public                         | code: 400                      |+
      | method: POST                       | body:                          |
      | path: /users/register/email        |   errors:                      |
      | headers:                           |     - message: >-              |
      |   X-Forwarded-For: 198.51.100.62   |         Validation failed for  |
      | payload:                           |         field "password".      |
      |   email: free-<run>@example.com    |         Value doesn't have the |
      |   password: too-short              |         correct format.        |
      | method: GET                        | code: 200                      |+
      | path: /users                       | body:                          |
      | query:                             |   data: []                     |
      |   fields: id                       |                                |
      |   filter[emails][address][_eq]: >- |                                |
      |     free-<run>@example.com         |                                |
