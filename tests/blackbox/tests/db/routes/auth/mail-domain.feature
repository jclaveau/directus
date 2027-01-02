Feature: An address is taken when its domain receives mail

  - The instance checks the domain of a registered address
    (AUTH_EMAIL_REFUSE_UNMAILABLE_DOMAIN) with a DNS server the file starts:
    - "mails.example.com" lists "mx.mails.example.com"
    - "hosted.example.com" lists "mx1.Corp.example.net"
    - "null-mx.example.com" lists none on purpose (RFC 7505)
    - "no-mx.example.com" exists without a mail server
    - "broken.example.com" gets SERVFAIL
    - any other domain does not exist
  - Two providers: `mockhost` hosts the mail of "corp.example.net"
    (MAIL_SERVERS) and verifies no address; `mockvouch` verifies addresses
    (EMAIL_VERIFIED_KEY) and hosts none.
  - No mail leaves the instance: its SMTP port is closed.
  - Public registration is a setting every user shares: the feature opens it,
    waiting for a mailed link, and puts it back once its scenarios ran.
  - `as: public` sends no credentials, any other request goes as the admin.
    `<run>` stands for a value unique to the scenario. A response cell states
    the keys it checks.

  Scenario: a registration is refused on a domain that receives no mail
    Then these requests get these responses:
      | request                                | response                      |
      | as: public                             | code: 400                     |+
      | method: POST                           | body:                         |
      | path: /users/register/email            |   errors:                     |
      | headers:                               |     - message: >-             |
      |   X-Forwarded-For: 198.51.100.61       |         Invalid payload.      |
      | payload:                               |         "unknown.example.com" |
      |   email: ana-<run>@unknown.example.com |         receives no           |
      |   password: registered-password        |         mail.                 |
      | as: public                             | code: 400                     |+
      | method: POST                           | body:                         |
      | path: /users/register/email            |   errors:                     |
      | headers:                               |     - message: >-             |
      |   X-Forwarded-For: 198.51.100.62       |         Invalid payload.      |
      | payload:                               |         "no-mx.example.com"   |
      |   email: ana-<run>@no-mx.example.com   |         receives no           |
      |   password: registered-password        |         mail.                 |
      | as: public                             | code: 400                     |+
      | method: POST                           | body:                         |
      | path: /users/register/email            |   errors:                     |
      | headers:                               |     - message: >-             |
      |   X-Forwarded-For: 198.51.100.63       |         Invalid payload.      |
      | payload:                               |         "null-mx.example.com" |
      |   email: ana-<run>@null-mx.example.com |         receives no           |
      |   password: registered-password        |         mail.                 |
      | method: GET                            | code: 200                     |+
      | path: /users                           | body:                         |
      | query:                                 |   data: []                    |
      |   fields: emails.address               |                               |
      |   filter:                              |                               |
      |     emails:                            |                               |
      |       address:                         |                               |
      |         _starts_with: ana-<run>@       |                               |

  Scenario: a registration waits for a DNS server that can tell
    Then these requests get these responses:
      | request                               | response                          |
      | as: public                            | code: 503                         |+
      | method: POST                          | body:                             |
      | path: /users/register/email           |   errors:                         |
      | headers:                              |     - message: >-                 |
      |   X-Forwarded-For: 198.51.100.64      |         Service "dns" is          |
      | payload:                              |         unavailable.              |
      |   email: ben-<run>@broken.example.com |         Could not check           |
      |   password: registered-password       |         that                      |
      |                                       |         "broken.example.com"      |
      |                                       |         receives mail:            |
      |                                       |         "ESERVFAIL".              |
      |                                       |       extensions:                 |
      |                                       |         code: SERVICE_UNAVAILABLE |
      |                                       |         service: dns              |

  Scenario: a registration keeps the account when its mail is lost
    # The answer comes before the mail: it tells nothing of either
    Given the rows of directus_users:
      | id    |
      | <dee> |
    And the rows of directus_user_emails:
      | id          | user  | address                     | contact |
      | <dee-email> | <dee> | dee-<run>@mails.example.com | true    |
    And the rows of directus_user_identities:
      | id          | user  | kind      | value       | email       |
      | <dee-proof> | <dee> | mail-link | <dee-email> | <dee-email> |
    Then these requests get these responses:
      | request                              | response                        |
      | as: public                           | code: 204                       |+
      | method: POST                         |                                 |
      | path: /users/register/email          |                                 |
      | headers:                             |                                 |
      |   X-Forwarded-For: 198.51.100.65     |                                 |
      | payload:                             |                                 |
      |   email: cal-<run>@mails.example.com |                                 |
      |   password: registered-password      |                                 |
      | as: public                           | code: 204                       |+
      | method: POST                         |                                 |
      | path: /users/register/email          |                                 |
      | headers:                             |                                 |
      |   X-Forwarded-For: 198.51.100.66     |                                 |
      | payload:                             |                                 |
      |   email: dee-<run>@mails.example.com |                                 |
      |   password: registered-password      |                                 |
      | method: GET                          | code: 200                       |+
      | path: /users                         | body:                           |
      | query:                               |   data:                         |
      |   fields:                            |     - status: unverified        |
      |     - status                         |       emails:                   |
      |     - emails.address                 |         - address: "cal-<run>@\ |
      |   filter:                            |             mails.example.com"  |
      |     emails:                          |                                 |
      |       address:                       |                                 |
      |         _starts_with: cal-<run>@     |                                 |

  Scenario: an address whose verification mail is lost is told so
    Given the rows of directus_users:
      | id    | token       |
      | <eli> | <eli-token> |
    And the rows of directus_user_emails:
      | id          | user  | address                     | contact |
      | <eli-email> | <eli> | eli-<run>@mails.example.com | true    |
    Then these requests get these responses:
      | request                                | response                 |
      | as: <eli-token>                        | code: 503                |+
      | method: POST                           | body:                    |
      | path: /users/me/emails                 |   errors:                |
      | payload:                               |     - message: >-        |
      |   address: eli-<run>@mails.example.com |         Service "email"  |
      |                                        |         is unavailable.  |
      |                                        |         Could not send   |
      |                                        |         the verification |
      |                                        |         mail.            |
      | as: public                             | code: 204                |+
      | method: POST                           |                          |
      | path: /auth/password/request           |                          |
      | payload:                               |                          |
      |   email: eli-<run>@mails.example.com   |                          |

  Scenario: the provider hosting the address's mail is offered first
    Given the rows of directus_users:
      | id    | token       |
      | <fay> | <fay-token> |
    Then these requests get these responses:
      | request                                  | response                      |
      | as: <fay-token>                          | code: 200                     |+
      | method: GET                              | body:                         |
      | path: /users/me/emails/proving-providers |   data: [mockhost, mockvouch] |
      | query:                                   |                               |
      |   address: fay@hosted.example.com        |                               |
      | as: <fay-token>                          | code: 200                     |+
      | method: GET                              | body:                         |
      | path: /users/me/emails/proving-providers |   data: [mockvouch]           |
      | query:                                   |                               |
      |   address: fay@mails.example.com         |                               |
      | as: <fay-token>                          | code: 200                     |+
      | method: GET                              | body:                         |
      | path: /users/me/emails/proving-providers |   data: [mockvouch]           |
      | query:                                   |                               |
      |   address: fay@unknown.example.com       |                               |
      | as: <fay-token>                          | code: 503                     |+
      | method: GET                              | body:                         |
      | path: /users/me/emails/proving-providers |   errors:                     |
      | query:                                   |     - message: >-             |
      |   address: fay@broken.example.com        |         Service "dns" is      |
      |                                          |         unavailable.          |
      |                                          |         Could not check       |
      |                                          |         that                  |
      |                                          |         "broken.example.com"  |
      |                                          |         receives mail:        |
      |                                          |         "ESERVFAIL".          |
