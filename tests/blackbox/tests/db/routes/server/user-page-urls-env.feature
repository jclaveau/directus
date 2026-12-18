Feature: An instance whose mails have no page to link refuses to start

  - A mail links a page of the site, never /admin: USER_RESET_PASSWORD_URL,
    USER_VERIFY_EMAIL_URL, USER_ACCEPT_INVITE_URL, USER_LOGIN_URL and
    USER_ACCOUNT_URL name them. An instance that leaves one unset refuses to
    start, unless USER_URLS_FALL_BACK_TO_ADMIN is true: it then links the
    /admin page of upstream.
  - An instance starts from the shared environment, which sets the five
    variables to the pages of the mail-link-pages endpoint. The variables a
    scenario sets override it; those it lists unset are left out.
  - An instance logs JSON lines (LOG_STYLE raw): an errors cell lists every
    message it logs at the error level, in their order.

  Scenario: an instance with no page to link refuses to start
    When an instance starts with these variables unset:
      | variable                |
      | USER_RESET_PASSWORD_URL |
      | USER_VERIFY_EMAIL_URL   |
      | USER_ACCEPT_INVITE_URL  |
      | USER_LOGIN_URL          |
      | USER_ACCOUNT_URL        |
    Then it exits with code 1, logging these errors:
      | errors                                                                         |
      | - 'USER_RESET_PASSWORD_URL is required, or USER_URLS_FALL_BACK_TO_ADMIN: true' |
      | - 'USER_VERIFY_EMAIL_URL is required, or USER_URLS_FALL_BACK_TO_ADMIN: true'   |
      | - 'USER_ACCEPT_INVITE_URL is required, or USER_URLS_FALL_BACK_TO_ADMIN: true'  |
      | - 'USER_LOGIN_URL is required, or USER_URLS_FALL_BACK_TO_ADMIN: true'          |
      | - 'USER_ACCOUNT_URL is required, or USER_URLS_FALL_BACK_TO_ADMIN: true'        |

  Scenario: an instance with one page left unset refuses to start
    When an instance starts with these variables unset:
      | variable       |
      | USER_LOGIN_URL |
    Then it exits with code 1, logging these errors:
      | errors                                                                |
      | - 'USER_LOGIN_URL is required, or USER_URLS_FALL_BACK_TO_ADMIN: true' |

  Scenario: an instance with no page to link starts under the switch
    Given the instance sets these variables:
      | variable                     | value |
      | USER_URLS_FALL_BACK_TO_ADMIN | true  |
    When an instance starts with these variables unset:
      | variable                |
      | USER_RESET_PASSWORD_URL |
      | USER_VERIFY_EMAIL_URL   |
      | USER_ACCEPT_INVITE_URL  |
      | USER_LOGIN_URL          |
      | USER_ACCOUNT_URL        |
    Then the instance answers /server/ping
