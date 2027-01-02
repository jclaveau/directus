Feature: A custom base's own layout frame sets no mail subject

  - EMAIL_TEMPLATES_PATH holds `user-invitation`, whose block captures the
    subject "Welcome", and lays out `base`, which lays itself out under
    `frame`, which assigns the subject "Frame" (445 A).
  - A request authenticates as the admin. `<run>` stands for a value unique to
    the scenario, and any other `<name>` for a uuid of its own. A response cell
    states the keys it checks.
  - Flows load in the background, so a request marked `eventually` is sent
    again until its response matches, for up to ten seconds.
  - The flow's mail operation is created before the flow is activated on it.

  Scenario: a mail sends the subject its template's block set, not the frame's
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
