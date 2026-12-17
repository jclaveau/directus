Feature: An instance refuses to start on CORS that lets any site read as its users

  - With CORS_ORIGIN true, 1 or a list holding either (cors reads a number like
    a boolean), cors echoes a request's Origin back as the allowed origin; with
    CORS_CREDENTIALS true too (its default), a browser sends the user's session
    cookie along and hands the answer to that site. An instance refuses to start
    on that combination while CORS_ENABLED is true.
  - An instance starts from the shared environment, which sets no CORS_*
    variable. The variables a scenario lists override it.
  - An instance logs JSON lines (LOG_STYLE raw): an errors cell lists every
    message it logs at the error level, in their order.
  - A response cell states the headers it checks; a header stated `~` is absent.

  Scenario: CORS_ORIGIN true with CORS_CREDENTIALS true refuses to start
    When an instance starts with these variables:
      | variable         | value |
      | CORS_ENABLED     | true  |
      | CORS_ORIGIN      | true  |
      | CORS_CREDENTIALS | true  |
    Then it exits with code 1, logging these errors:
      | errors                                                        |
      | - >-                                                          |+
      |   "CORS_ORIGIN" Environment Variable is true while            |
      |   "CORS_CREDENTIALS" is true, which lets any site read what a |
      |   logged-in user reads: list the allowed origins, or set      |
      |   CORS_CREDENTIALS=false.                                     |

  Scenario: CORS_ORIGIN true with CORS_CREDENTIALS unset refuses to start
    When an instance starts with these variables:
      | variable     | value |
      | CORS_ENABLED | true  |
      | CORS_ORIGIN  | true  |
    Then it exits with code 1, logging these errors:
      | errors                                                        |
      | - >-                                                          |+
      |   "CORS_ORIGIN" Environment Variable is true while            |
      |   "CORS_CREDENTIALS" is true, which lets any site read what a |
      |   logged-in user reads: list the allowed origins, or set      |
      |   CORS_CREDENTIALS=false.                                     |

  Scenario: CORS_ORIGIN 1, which cors reads as true, refuses to start
    When an instance starts with these variables:
      | variable         | value |
      | CORS_ENABLED     | true  |
      | CORS_ORIGIN      | 1     |
      | CORS_CREDENTIALS | true  |
    Then it exits with code 1, logging these errors:
      | errors                                                        |
      | - >-                                                          |+
      |   "CORS_ORIGIN" Environment Variable is 1 while               |
      |   "CORS_CREDENTIALS" is true, which lets any site read what a |
      |   logged-in user reads: list the allowed origins, or set      |
      |   CORS_CREDENTIALS=false.                                     |

  Scenario: a list of origins holding true refuses to start
    When an instance starts with these variables:
      | variable         | value                      |
      | CORS_ENABLED     | true                       |
      | CORS_ORIGIN      | https://a.example.com,true |
      | CORS_CREDENTIALS | true                       |
    Then it exits with code 1, logging these errors:
      | errors                                                          |
      | - >-                                                            |+
      |   "CORS_ORIGIN" Environment Variable is                         |
      |   ["https://a.example.com",true] while "CORS_CREDENTIALS" is    |
      |   true, which lets any site read what a logged-in user reads:   |
      |   list the allowed origins, or set CORS_CREDENTIALS=false.      |

  Scenario: CORS_ORIGIN true with CORS_CREDENTIALS false starts, sending no credentials
    When an instance starts with these variables:
      | variable         | value |
      | CORS_ENABLED     | true  |
      | CORS_ORIGIN      | true  |
      | CORS_CREDENTIALS | false |
    Then these requests get these responses:
      | request                            | response                              |
      | method: GET                        | code: 200                             |+
      | path: /server/ping                 | headers:                              |
      | headers:                           |   access-control-allow-origin: >-     |
      |   origin: https://any-site.example |     https://any-site.example          |
      |                                    |   access-control-allow-credentials: ~ |

  Scenario: CORS_ORIGIN * starts, answering *
    When an instance starts with these variables:
      | variable         | value |
      | CORS_ENABLED     | true  |
      | CORS_ORIGIN      | *     |
      | CORS_CREDENTIALS | true  |
    Then these requests get these responses:
      | request                            | response                           |
      | method: GET                        | code: 200                          |+
      | path: /server/ping                 | headers:                           |
      | headers:                           |   access-control-allow-origin: '*' |
      |   origin: https://any-site.example |                                    |

  Scenario: a list of origins starts, answering the listed origin only
    When an instance starts with these variables:
      | variable         | value                                         |
      | CORS_ENABLED     | true                                          |
      | CORS_ORIGIN      | https://app.example.com,https://b.example.com |
      | CORS_CREDENTIALS | true                                          |
    Then these requests get these responses:
      | request                            | response                               |
      | method: GET                        | code: 200                              |+
      | path: /server/ping                 | headers:                               |
      | headers:                           |   access-control-allow-origin: >-      |
      |   origin: https://app.example.com  |     https://app.example.com            |
      |                                    |   access-control-allow-credentials: >- |
      |                                    |     true                               |
      | method: GET                        | code: 200                              |+
      | path: /server/ping                 | headers:                               |
      | headers:                           |   access-control-allow-origin: ~       |
      |   origin: https://any-site.example |                                        |

  Scenario: CORS_ENABLED false starts whatever CORS_ORIGIN and CORS_CREDENTIALS say
    When an instance starts with these variables:
      | variable         | value |
      | CORS_ENABLED     | false |
      | CORS_ORIGIN      | true  |
      | CORS_CREDENTIALS | true  |
    Then these requests get these responses:
      | request                            | response                         |
      | method: GET                        | code: 200                        |+
      | path: /server/ping                 | headers:                         |
      | headers:                           |   access-control-allow-origin: ~ |
      |   origin: https://any-site.example |                                  |
