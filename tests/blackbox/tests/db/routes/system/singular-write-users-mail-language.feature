Feature: A mail is written in the language of the request that sends it

  - The fork's mails have an en and a fr text. The Accept-Language header of
    the request picks one: `fr-FR` and `fr` both pick fr, a language with no
    text falls back to en (2 A). A language whose q-value is malformed is
    passed over, never refused (4 A).
  - Without a language in the request, the recipient's saved `language` picks
    it; the request's language beats the saved one (3 A).
  - The reset mail is sent without being awaited: `these mails were sent`
    polls the mailpit service the instances mail to.
  - A request authenticates as the admin. `<run>` stands for a value unique to
    the scenario. A response cell states the keys it checks.

  Scenario: a request in fr-FR gets the French mail
    Given the rows of directus_users:
      | id     | language |
      | <user> | null     |
    And the rows of directus_user_emails:
      | id           | user   | address                  | contact |
      | <user-email> | <user> | french-<run>@example.com | true    |
    And the rows of directus_user_identities:
      | id           | user   | kind      | value        | email        |
      | <user-proof> | <user> | mail-link | <user-email> | <user-email> |
    Then these requests get these responses:
      | request                           | response  |
      | method: POST                      | code: 204 |+
      | path: /auth/password/request      |           |
      | headers:                          |           |
      |   Accept-Language: fr-FR          |           |
      | payload:                          |           |
      |   email: french-<run>@example.com |           |
    And these mails were sent:
      | to                       | mail                                                 |
      | french-<run>@example.com | subject: Demande de réinitialisation du mot de passe |

  Scenario: a request in a language the mails have no text in gets the English mail
    Given the rows of directus_users:
      | id     | language |
      | <user> | null     |
    And the rows of directus_user_emails:
      | id           | user   | address                  | contact |
      | <user-email> | <user> | german-<run>@example.com | true    |
    And the rows of directus_user_identities:
      | id           | user   | kind      | value        | email        |
      | <user-proof> | <user> | mail-link | <user-email> | <user-email> |
    Then these requests get these responses:
      | request                           | response  |
      | method: POST                      | code: 204 |+
      | path: /auth/password/request      |           |
      | headers:                          |           |
      |   Accept-Language: de-DE          |           |
      | payload:                          |           |
      |   email: german-<run>@example.com |           |
    And these mails were sent:
      | to                       | mail                            |
      | german-<run>@example.com | subject: Password Reset Request |

  Scenario: a language with a malformed q-value is passed over, the mail still goes
    Given the rows of directus_users:
      | id     | language |
      | <user> | null     |
    And the rows of directus_user_emails:
      | id           | user   | address                     | contact |
      | <user-email> | <user> | malformed-<run>@example.com | true    |
    And the rows of directus_user_identities:
      | id           | user   | kind      | value        | email        |
      | <user-proof> | <user> | mail-link | <user-email> | <user-email> |
    Then these requests get these responses:
      | request                              | response  |
      | method: POST                         | code: 204 |+
      | path: /auth/password/request         |           |
      | headers:                             |           |
      |   Accept-Language: fr;q=abc          |           |
      | payload:                             |           |
      |   email: malformed-<run>@example.com |           |
    And these mails were sent:
      | to                          | mail                            |
      | malformed-<run>@example.com | subject: Password Reset Request |

  Scenario: a request without a language gets the mail in the saved language
    Given the rows of directus_users:
      | id     | language |
      | <user> | fr-FR    |
    And the rows of directus_user_emails:
      | id           | user   | address                 | contact |
      | <user-email> | <user> | saved-<run>@example.com | true    |
    And the rows of directus_user_identities:
      | id           | user   | kind      | value        | email        |
      | <user-proof> | <user> | mail-link | <user-email> | <user-email> |
    Then these requests get these responses:
      | request                          | response  |
      | method: POST                     | code: 204 |+
      | path: /auth/password/request     |           |
      | payload:                         |           |
      |   email: saved-<run>@example.com |           |
    And these mails were sent:
      | to                      | mail                                                 |
      | saved-<run>@example.com | subject: Demande de réinitialisation du mot de passe |

  Scenario: the language of the request beats the saved language
    Given the rows of directus_users:
      | id     | language |
      | <user> | en-US    |
    And the rows of directus_user_emails:
      | id           | user   | address                   | contact |
      | <user-email> | <user> | browser-<run>@example.com | true    |
    And the rows of directus_user_identities:
      | id           | user   | kind      | value        | email        |
      | <user-proof> | <user> | mail-link | <user-email> | <user-email> |
    Then these requests get these responses:
      | request                            | response  |
      | method: POST                       | code: 204 |+
      | path: /auth/password/request       |           |
      | headers:                           |           |
      |   Accept-Language: fr-FR           |           |
      | payload:                           |           |
      |   email: browser-<run>@example.com |           |
    And these mails were sent:
      | to                        | mail                                                 |
      | browser-<run>@example.com | subject: Demande de réinitialisation du mot de passe |

  Scenario: the language the request prefers is the one of the mail, in any order
    Given the rows of directus_users:
      | id     | language |
      | <user> | null     |
    And the rows of directus_user_emails:
      | id           | user   | address                   | contact |
      | <user-email> | <user> | prefers-<run>@example.com | true    |
    And the rows of directus_user_identities:
      | id           | user   | kind      | value        | email        |
      | <user-proof> | <user> | mail-link | <user-email> | <user-email> |
    Then these requests get these responses:
      | request                               | response  |
      | method: POST                          | code: 204 |+
      | path: /auth/password/request          |           |
      | headers:                              |           |
      |   Accept-Language: en;q=0.5, fr;q=0.9 |           |
      | payload:                              |           |
      |   email: prefers-<run>@example.com    |           |
    And these mails were sent:
      | to                        | mail                          |
      | prefers-<run>@example.com | subject: >-                   |+
      |                           |   Demande de réinitialisation |
      |                           |   du mot de passe             |
