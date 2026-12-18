Feature: Each kind of mail reaches a real gmail inbox

  - The instance mails through gmail's SMTP server as the CI account, to
    `<gmail-user>+<tag>-<run>@gmail.com`: the account's own inbox, read back
    over IMAP. Every other feature mails to mailpit.
  - The gmail job's database serves this feature alone: the registration
    settings it writes are not put back.
  - A request authenticates as the admin. `<run>` stands for a value unique to
    the scenario. A response cell states the keys it checks.

  Scenario: a reset request mails a gmail address
    Given the rows of directus_users:
      | id          |
      | <resetting> |
    And the rows of directus_user_emails:
      | id      | user        | address                            |
      | <email> | <resetting> | <gmail-user>+reset-<run>@gmail.com |
    And the rows of directus_user_identities:
      | id      | user        | kind      | value                              | email   |
      | <proof> | <resetting> | mail-link | <gmail-user>+reset-<run>@gmail.com | <email> |
    Then these requests get these responses:
      | request                                     | response  |
      | method: POST                                | code: 204 |+
      | path: /auth/password/request                |           |
      | payload:                                    |           |
      |   email: <gmail-user>+reset-<run>@gmail.com |           |
    And these mails were sent:
      | to                                 | mail                            |
      | <gmail-user>+reset-<run>@gmail.com | subject: Password Reset Request |+
      |                                    | from: Scalabus                  |

  Scenario: a registration mails its gmail address the verification link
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
      | request                                   | response  |
      | method: POST                              | code: 204 |+
      | path: /users/register/email               |           |
      | headers:                                  |           |
      |   X-Forwarded-For: 198.51.100.41          |           |
      | payload:                                  |           |
      |   email: <gmail-user>+new-<run>@gmail.com |           |
      |   password: registered-password           |           |
    And these mails were sent:
      | to                               | mail                               |
      | <gmail-user>+new-<run>@gmail.com | subject: Verify your email address |+
      |                                  | from: Scalabus                     |

  Scenario: a registration with a held gmail address mails its holder
    Given the rows of directus_users:
      | id       | password                                                              |
      | <holder> | $argon2id$v=19$m=1024,p=1,t=1$BcPsdrIsNpFpkpLtDh95FA$PyzvmEPs65/hmc0s |
    And the rows of directus_user_emails:
      | id        | user     | address                           | primary |
      | <address> | <holder> | <gmail-user>+held-<run>@gmail.com | true    |
    And the rows of directus_user_identities:
      | id      | user     | kind      | value                             | email     |
      | <proof> | <holder> | mail-link | <gmail-user>+held-<run>@gmail.com | <address> |
    Then these requests get these responses:
      | request                                    | response  |
      | method: PATCH                              | code: 200 |+
      | path: /settings                            |           |
      | payload:                                   |           |
      |   public_registration: true                |           |
      |   public_registration_verify_email: true   |           |
      |   public_registration_role: null           |           |
      |   public_registration_email_filter: null   |           |
      | method: POST                               | code: 204 |+
      | path: /users/register/email                |           |
      | headers:                                   |           |
      |   X-Forwarded-For: 198.51.100.42           |           |
      | payload:                                   |           |
      |   email: <gmail-user>+held-<run>@gmail.com |           |
      |   password: registered-password            |           |
    And these mails were sent:
      | to                                | mail                                 |
      | <gmail-user>+held-<run>@gmail.com | subject: You already have an account |+
      |                                   | from: Scalabus                       |
