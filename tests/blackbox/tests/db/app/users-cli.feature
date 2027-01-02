Feature: The users commands write the accounts a password login opens

  - Each command runs the built `directus` in a process of its own, with the
    running instance's env.
  - A result states the exit code, the id printed, and each error logged.
    `<run>` stands for a value unique to the scenario, any other `<name>` for
    the uuid of a role or of an account `users create` printed.

  Scenario: users create makes an active account logging in by its address
    Given these roles:
      | id     |
      | <crew> |
    When these commands run:
      | command                              | result                        |
      | run: users create                    | code: 0                       |+
      | options:                             | printed: <ada>                |
      |   email: Ada-<run>@example.com       | logged: []                    |
      |   password: first-password           |                               |
      |   role: <crew>                       |                               |
      | run: users create                    | code: 1                       |+
      | options:                             | printed: null                 |
      |   email: ada-<run>@example.com       | logged:                       |
      |   password: other-password           |   - >-                        |
      |   role: <crew>                       |     "Ada-<run>@example.com"   |
      |                                      |     is already linked to      |
      |                                      |     another account.          |
      | run: users create                    | code: 1                       |+
      | options:                             | printed: null                 |
      |   email: bob-<run>@example.com       | logged:                       |
      |   password: first-password           |   - >-                        |
      |                                      |     Email, password, role are |
      |                                      |     required                  |
    Then these accounts are stored:
      | id    | role   | status | emails                                          |
      | <ada> | <crew> | active | [{address: Ada-<run>@example.com, contact: true}] |
    And these logins are answered:
      | email                 | password       | code |
      | ada-<run>@example.com | first-password | 200  |
      | ada-<run>@example.com | other-password | 401  |
      | bob-<run>@example.com | first-password | 401  |

  Scenario: users passwd changes the password of the account holding an address
    Given these roles:
      | id     |
      | <crew> |
    When these commands run:
      | command                              | result                        |
      | run: users create                    | code: 0                       |+
      | options:                             | printed: <ada>                |
      |   email: Ada-<run>@example.com       | logged: []                    |
      |   password: first-password           |                               |
      |   role: <crew>                       |                               |
      | run: users passwd                    | code: 0                       |+
      | options:                             | printed: null                 |
      |   email: ada-<run>@EXAMPLE.com       | logged: []                    |
      |   password: other-password           |                               |
      | run: users passwd                    | code: 1                       |+
      | options:                             | printed: null                 |
      |   email: bob-<run>@example.com       | logged:                       |
      |   password: other-password           |   - >-                        |
      |                                      |     No such user by this      |
      |                                      |     email                     |
      | run: users passwd                    | code: 1                       |+
      | options:                             | printed: null                 |
      |   email: ada-<run>@example.com       | logged:                       |
      |                                      |   - >-                        |
      |                                      |     Email and password are    |
      |                                      |     required                  |
    Then these logins are answered:
      | email                 | password       | code |
      | ada-<run>@example.com | first-password | 401  |
      | ada-<run>@example.com | other-password | 200  |
      | bob-<run>@example.com | other-password | 401  |
