Feature: A flow's mail takes the subject its operation gives, else its template's

  - EMAIL_TEMPLATES_PATH holds `user-invitation`, whose
    `{% capture subject %}` sets "Welcome" (434 B), and which lays out a
    `base` capturing "News" that never sets the subject (443 A).
  - A request authenticates as the admin. `<run>` stands for a value unique to
    the scenario, and any other `<name>` for a uuid of its own. A response cell
    states the keys it checks.
  - Flows load in the background, so a request marked `eventually` is sent
    again until its response matches, for up to ten seconds.
  - The flow's mail operation is created before the flow is activated on it.

  Scenario: a mail operation without a subject sends the template's, not its base's
    Given these requests are sent:
      | request                       | response  |
      | method: POST                  | code: 200 |+
      | path: /flows                  |           |
      | payload:                      |           |
      |   id: <flow>                  |           |
      |   name: mail-subject-<run>    |           |
      |   trigger: webhook            |           |
      |   status: inactive            |           |
      |   accountability: null        |           |
      |   options:                    |           |
      |     method: POST              |           |
      | method: POST                  | code: 200 |+
      | path: /operations             |           |
      | payload:                      |           |
      |   id: <mailing>               |           |
      |   flow: <flow>                |           |
      |   key: mailing                |           |
      |   type: mail                  |           |
      |   position_x: 20              |           |
      |   position_y: 1               |           |
      |   options:                    |           |
      |     to:                       |           |
      |       - ann-<run>@example.com |           |
      |     type: template            |           |
      |     template: user-invitation |           |
      |     data: {}                  |           |
      | method: PATCH                 | code: 200 |+
      | path: /flows/<flow>           |           |
      | payload:                      |           |
      |   status: active              |           |
      |   operation: <mailing>        |           |
    Then these requests get these responses:
      | request                     | response  |
      | method: POST                | code: 204 |+
      | path: /flows/trigger/<flow> |           |
      | eventually: true            |           |
      | method: DELETE              | code: 204 |+
      | path: /flows/<flow>         |           |
    And these mails were sent:
      | to                    | mail             |
      | ann-<run>@example.com | subject: Welcome |+
      |                       | link: null       |

  Scenario: a mail operation's subject wins over the template's
    Given these requests are sent:
      | request                       | response  |
      | method: POST                  | code: 200 |+
      | path: /flows                  |           |
      | payload:                      |           |
      |   id: <flow>                  |           |
      |   name: mail-subject-<run>    |           |
      |   trigger: webhook            |           |
      |   status: inactive            |           |
      |   accountability: null        |           |
      |   options:                    |           |
      |     method: POST              |           |
      | method: POST                  | code: 200 |+
      | path: /operations             |           |
      | payload:                      |           |
      |   id: <mailing>               |           |
      |   flow: <flow>                |           |
      |   key: mailing                |           |
      |   type: mail                  |           |
      |   position_x: 20              |           |
      |   position_y: 1               |           |
      |   options:                    |           |
      |     to:                       |           |
      |       - bob-<run>@example.com |           |
      |     type: template            |           |
      |     template: user-invitation |           |
      |     subject: Join ACME        |           |
      |     data: {}                  |           |
      | method: PATCH                 | code: 200 |+
      | path: /flows/<flow>           |           |
      | payload:                      |           |
      |   status: active              |           |
      |   operation: <mailing>        |           |
    Then these requests get these responses:
      | request                     | response  |
      | method: POST                | code: 204 |+
      | path: /flows/trigger/<flow> |           |
      | eventually: true            |           |
      | method: DELETE              | code: 204 |+
      | path: /flows/<flow>         |           |
    And these mails were sent:
      | to                    | mail               |
      | bob-<run>@example.com | subject: Join ACME |+
      |                       | link: null         |
