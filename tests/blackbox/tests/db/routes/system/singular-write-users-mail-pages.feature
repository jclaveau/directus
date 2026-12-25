Feature: A mail links the page its instance names, else the /admin page of upstream

  - The instance sets USER_VERIFY_EMAIL_URL
    "https://front.example.com/verified" and leaves the other pages unset
    under USER_URLS_FALL_BACK_TO_ADMIN: their mails link the /admin page. Its
    PUBLIC_URL is "https://cms.example.com".
  - USER_IDENTITY_VERIFY_URL_ALLOW_LIST holds
    "https://app.example.com/verify": an address is verified on it, or on
    the instance's own page.
  - EMAIL_TEMPLATES_PATH holds one template, `user-invitation`: it has one
    text, so its whole mail goes in en, subject included.
  - The project has no name, and a logo of its own. The settings are shared: the
    feature puts them back once its scenarios ran.
  - A `link` is the path a mail's button links to, null for none.
  - A request authenticates as the admin, or with the token its `as` cell
    holds. `<run>` stands for a value unique to the scenario, and any other
    `<name>` for a uuid of its own. A response cell states the keys it checks.

  Scenario: a reset mail links the admin page, under the name of the fork
    Given the rows of directus_users:
      | id    | password       |
      | <ada> | first-password |
    And the rows of directus_user_emails:
      | id     | user  | address               | contact |
      | <home> | <ada> | ada-<run>@example.com | true    |
    And the rows of directus_user_identities:
      | id           | user  | kind      | value  | email  |
      | <home-proof> | <ada> | mail-link | <home> | <home> |
    Then these requests get these responses:
      | request                        | response  |
      | method: POST                   | code: 204 |+
      | path: /auth/password/request   |           |
      | payload:                       |           |
      |   email: ada-<run>@example.com |           |
    And these mails were sent:
      | to                    | mail                            |
      | ada-<run>@example.com | subject: Password Reset Request |+
      |                       | from: Scalabus                  |
      |                       | link: /admin/reset-password     |
      |                       | inlineFiles: []                 |

  Scenario: an address is verified on an allowed page, in the request's language
    Given the rows of directus_users:
      | id    | token       |
      | <bob> | <bob-token> |
    And the rows of directus_user_emails:
      | id     | user  | address                | contact |
      | <home> | <bob> | home-<run>@example.com | true    |
      | <work> | <bob> | work-<run>@example.com | false   |
      | <spam> | <bob> | spam-<run>@example.com | false   |
    Then these requests get these responses:
      | request                                | response                              |
      | as: <bob-token>                        | code: 204                             |+
      | method: POST                           |                                       |
      | path: /users/me/emails                 |                                       |
      | headers:                               |                                       |
      |   Accept-Language: fr-FR               |                                       |
      | payload:                               |                                       |
      |   address: home-<run>@example.com      |                                       |
      |   verification_url: >-                 |                                       |
      |     https://app.example.com/verify?a=b |                                       |
      | as: <bob-token>                        | code: 204                             |+
      | method: POST                           |                                       |
      | path: /users/me/emails                 |                                       |
      | payload:                               |                                       |
      |   address: work-<run>@example.com      |                                       |
      |   verification_url: >-                 |                                       |
      |     https://front.example.com/verified |                                       |
      | as: <bob-token>                        | code: 400                             |+
      | method: POST                           | body:                                 |
      | path: /users/me/emails                 |   errors:                             |
      | payload:                               |     - message: >-                     |
      |   address: spam-<run>@example.com      |         Invalid payload. URL          |
      |   verification_url: >-                 |         "https://front.example.com/x" |
      |     https://front.example.com/x        |         can't be used to verify       |
      |                                        |         addresses.                    |
    And these mails were sent:
      | to                     | mail                                   |
      | home-<run>@example.com | subject: Vérifiez votre adresse e-mail |+
      |                        | link: /verify                          |
      | work-<run>@example.com | subject: Verify your email address     |+
      |                        | link: /verified                        |

  Scenario: an invitation in fr keeps the en subject of a custom template
    Given these requests are sent:
      | request               | response  |
      | method: POST          | code: 200 |+
      | path: /roles          |           |
      | payload:              |           |
      |   id: <invitee-role>  |           |
      |   name: invitee-<run> |           |
    Then these requests get these responses:
      | request                         | response  |
      | method: POST                    | code: 204 |+
      | path: /users/invite             |           |
      | headers:                        |           |
      |   Accept-Language: fr-FR        |           |
      | payload:                        |           |
      |   email: cleo-<run>@example.com |           |
      |   role: <invitee-role>          |           |
    And these mails were sent:
      | to                     | mail                         |
      | cleo-<run>@example.com | subject: You've been invited |+
      |                        | link: /admin/accept-invite   |

  Scenario: a comment notifies who it mentions, linking the item in the admin
    Given these requests are sent:
      | request                                 | response  |
      | method: POST                            | code: 200 |+
      | path: /items/test_mail_pages_notes      |           |
      | payload:                                |           |
      |   name: mentioned-<run>                 |           |
      | remember: entry                         |           |
      | method: POST                            | code: 200 |+
      | path: /policies                         |           |
      | payload:                                |           |
      |   id: <reader-policy>                   |           |
      |   name: reader-<run>                    |           |
      |   app_access: true                      |           |
      |   permissions:                          |           |
      |     - collection: test_mail_pages_notes |           |
      |       action: read                      |           |
      |       fields:                           |           |
      |         - '*'                           |           |
    And the rows of directus_users:
      | id    | first_name |
      | <dan> | Dan        |
    And the rows of directus_user_emails:
      | id     | user  | address               | contact |
      | <home> | <dan> | dan-<run>@example.com | true    |
    And the rows of directus_user_identities:
      | id           | user  | kind      | value  | email  |
      | <home-proof> | <dan> | mail-link | <home> | <home> |
    And the rows of directus_access:
      | id              | user  | policy          |
      | <reader-access> | <dan> | <reader-policy> |
    Then these requests get these responses:
      | request                             | response                                |
      | method: POST                        | code: 200                               |+
      | path: /comments                     |                                         |
      | payload:                            |                                         |
      |   collection: test_mail_pages_notes |                                         |
      |   item: '<entry>'                   |                                         |
      |   comment: '@<dan> look'            |                                         |
      | method: GET                         | code: 200                               |+
      | path: /notifications                | body:                                   |
      | query:                              |   data:                                 |
      |   fields: subject,message           |     - subject: >-                       |
      |   filter[recipient][_eq]: <dan>     |         You were mentioned in           |
      |                                     |         test_mail_pages_notes           |
      |                                     |       message: "\\n\                    |
      |                                     |         Hello Dan,\\n\\n\               |
      |                                     |         Unknown User has mentioned you\ |
      |                                     |         \ in a comment:\\n\\n\          |
      |                                     |         > \\x3Cem>Dan</em> look\\n\\n\  |
      |                                     |         <a href=\"https://\             |
      |                                     |         cms.example.com/admin/content\  |
      |                                     |         /test_mail_pages_notes/<entry>\ |
      |                                     |         \">Click here to view.</a>\\n"  |
    And these mails were sent:
      | to                    | mail                    |
      | dan-<run>@example.com | subject: >-             |+
      |                       |   You were mentioned in |
      |                       |   test_mail_pages_notes |
      |                       | link: null              |
