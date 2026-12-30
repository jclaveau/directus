Feature: An extension's env prefix under a core one boots, and a typo ends it

  An extension names the variables it reads with defineEnv, under its own
  prefix. That prefix may sit under a core one: DB_VACUUM_ is under DB_. A
  variable set under a core prefix that neither core nor an extension declares
  is a typo, and the instance exits with code 1 before it listens: the log
  names the core prefix, then every extension whose prefix the typo is under,
  one line each (a blank line in the error below parts two lines).

  A variable an extension declares under a core prefix of several words, which
  its own prefix is not under, is refused too: ASSETS_ is not under
  ASSETS_CONTENT_SECURITY_POLICY_, which core reads as one helmet option.

  A variable an extension declares without a default is required: left unset,
  the instance exits with code 1 too. So does a variable one extension declares
  with a default and another without one, set or not.

  Scenario: a prefix under a core one boots and reads its variable
    Given these extensions declare these variables:
      | extension | prefix     | variable                 | type   |
      | vacuum    | DB_VACUUM_ | DB_VACUUM_CRON_FREQUENCY | string |
    And the process env sets these variables:
      | variable                 | value     |
      | DB_VACUUM_CRON_FREQUENCY | 0 6 * * * |
    When an instance starts
    Then the instance answers /server/ping
    And these requests get these responses:
      | request       | response                                 |
      | method: GET   | code: 200                                |+
      | path: /vacuum | body:                                    |
      |               |   data:                                  |
      |               |     DB_VACUUM_CRON_FREQUENCY: 0 6 * * *  |

  Scenario: a variable under a core prefix its prefix is not under ends the boot
    Given these extensions declare these variables:
      | extension | prefix  | variable                           | type   |
      | vacuum    | ASSETS_ | ASSETS_CONTENT_SECURITY_POLICY_FOO | string |
    And the process env sets these variables:
      | variable                           | value |
      | ASSETS_CONTENT_SECURITY_POLICY_FOO | bar   |
    When an instance starts
    Then the instance exits with code 1, never having answered /server/ping
    And its log holds this error:
      """
      Env variable "ASSETS_CONTENT_SECURITY_POLICY_FOO" is under the core prefix
      "ASSETS_CONTENT_SECURITY_POLICY_"; name its prefix under it.
      """

  Scenario: a typo under an extension's prefix under a core one ends the boot
    Given these extensions declare these variables:
      | extension | prefix     | variable                 | type   |
      | vacuum    | DB_VACUUM_ | DB_VACUUM_CRON_FREQUENCY | string |
    And the process env sets these variables:
      | variable                 | value     |
      | DB_VACUUM_CRON_FREQUENCY | 0 6 * * * |
      | DB_VACUUM_CRON_FREQUNCY  | 0 6 * * * |
    When an instance starts
    Then the instance exits with code 1, never having answered /server/ping
    And its log holds this error:
      """
      "DB_VACUUM_CRON_FREQUNCY" is under the core prefix "DB_", but core declares
      no such variable.

      "DB_VACUUM_CRON_FREQUNCY" is under the prefix "DB_VACUUM_" of the extension
      "vacuum", which declares no such variable.
      """

  Scenario: a typo under a prefix two extensions declare names both
    Given these extensions declare these variables:
      | extension | prefix      | variable        | type   |
      | alpha     | DB_REPLICA_ | DB_REPLICA_HOST | string |
      | beta      | DB_REPLICA_ | DB_REPLICA_PORT | number |
    And the process env sets these variables:
      | variable        | value     |
      | DB_REPLICA_HOST | localhost |
      | DB_REPLICA_PORT | 5432      |
      | DB_REPLICA_TYP  | pg        |
    When an instance starts
    Then the instance exits with code 1, never having answered /server/ping
    And its log holds this error:
      """
      "DB_REPLICA_TYP" is under the core prefix "DB_", but core declares no such
      variable.

      "DB_REPLICA_TYP" is under the prefix "DB_REPLICA_" of the extension
      "alpha", which declares no such variable.

      "DB_REPLICA_TYP" is under the prefix "DB_REPLICA_" of the extension "beta",
      which declares no such variable.
      """

  Scenario: a variable declared without a default and left unset ends the boot
    Given these extensions declare these variables:
      | extension | prefix     | variable                 | type   |
      | vacuum    | DB_VACUUM_ | DB_VACUUM_CRON_FREQUENCY | string |
    When an instance starts
    Then the instance exits with code 1, never having answered /server/ping
    And its log holds this error:
      """
      Extension "vacuum": "DB_VACUUM_CRON_FREQUENCY" is not set.
      """

  Scenario: a default on a variable another extension declares without one ends the boot
    Given these extensions declare these variables:
      | extension | prefix      | variable        | type   | default |
      | alpha     | DB_REPLICA_ | DB_REPLICA_PORT | number |         |
      | beta      | DB_REPLICA_ | DB_REPLICA_PORT | number | 5432    |
    And the process env sets these variables:
      | variable        | value |
      | DB_REPLICA_PORT | 5433  |
    When an instance starts
    Then the instance exits with code 1, never having answered /server/ping
    And its log holds this error:
      """
      Extension "beta" declares "DB_REPLICA_PORT" default 5432, which extension
      "alpha" declares without one.
      """
