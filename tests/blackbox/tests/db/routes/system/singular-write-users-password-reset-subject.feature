Feature: A reset mail takes the subject its template assigns, when it is text

  - EMAIL_TEMPLATES_PATH holds one template, `password-reset`, which assigns
    the subject `nil` for an address starting with `nil-`, else "Reset"
    (436 A).
  - The reset mail is sent without being awaited: `these mails were sent`
    polls the mailpit service the instances mail to. A mail refused for its
    subject is only logged, and the request still answers 204.
  - `no mail was sent to` reads once, after the mail of a later request came.
  - `<run>` stands for a value unique to the scenario, and any other `<name>`
    for a uuid of its own. A response cell states the keys it checks.

  Scenario: a template assigning a nil subject sends no reset mail
    Given the rows of directus_users:
      | id          |
      | <nil-user>  |
      | <text-user> |
    And the rows of directus_user_emails:
      | id             | user        | address                | contact |
      | <nil-address>  | <nil-user>  | nil-<run>@example.com  | true    |
      | <text-address> | <text-user> | text-<run>@example.com | true    |
    And the rows of directus_user_identities:
      | id           | user        | kind      | value          | email          |
      | <nil-proof>  | <nil-user>  | mail-link | <nil-address>  | <nil-address>  |
      | <text-proof> | <text-user> | mail-link | <text-address> | <text-address> |
    Then these requests get these responses:
      | request                         | response  |
      | method: POST                    | code: 204 |+
      | path: /auth/password/request    |           |
      | payload:                        |           |
      |   email: nil-<run>@example.com  |           |
      | method: POST                    | code: 204 |+
      | path: /auth/password/request    |           |
      | payload:                        |           |
      |   email: text-<run>@example.com |           |
    And these mails were sent:
      | to                     | mail           |
      | text-<run>@example.com | subject: Reset |
    And no mail was sent to:
      | to                    |
      | nil-<run>@example.com |

  Scenario: a template assigning a text subject sends the reset mail under it
    Given the rows of directus_users:
      | id     | password                                                              |
      | <user> | $argon2id$v=19$m=1024,p=1,t=1$BcPsdrIsNpFpkpLtDh95FA$PyzvmEPs65/hmc0s |
    And the rows of directus_user_emails:
      | id        | user   | address                  | contact |
      | <address> | <user> | mailed-<run>@example.com | true    |
    And the rows of directus_user_identities:
      | id      | user   | kind      | value     | email     |
      | <proof> | <user> | mail-link | <address> | <address> |
    Then these requests get these responses:
      | request                           | response  |
      | method: POST                      | code: 204 |+
      | path: /auth/password/request      |           |
      | payload:                          |           |
      |   email: mailed-<run>@example.com |           |
    And these mails were sent:
      | to                       | mail           |
      | mailed-<run>@example.com | subject: Reset |+
      |                          | link: null     |
