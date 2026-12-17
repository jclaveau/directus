Feature: Every file of a shard reports its completion to the sequential gate

  The `after` files of a shard wait until every other file of the shard has
  reported its completion. A file that never reports holds all of them until
  their 600 s gate times out, and the 10-minute wall of timeouts hides the
  error that caused it.

  Vitest runs no hook for a file whose every test is skipped, nor for a file
  that fails to load. A completion posted from a setup file's `afterAll` is
  then never sent, so it has to come from somewhere every file reaches.

  The gate counts the completions posted, so one posted twice opens it a file
  early: an `after` file then drops what a file still running reads.

  A `before` file waits for the `before` files ahead of it. A file whose every
  test is skipped runs no gate and reports at once, so a gate counting every
  completion opens on it: `common.test.ts` then ran beside `seed-database`.

  Scenario: a skipped file and a file that fails to load report like a passing one
    Given a shard of these files:
      | file               |
      | passing.fixture.ts |
      | skipped.fixture.ts |
      | broken.fixture.ts  |
    When the shard runs with the suite's setup files and reporters
    Then each of them posted its completion

  Scenario: a completion whose answer is lost is not posted again
    Given a shard of these files:
      | file               |
      | passing.fixture.ts |
      | skipped.fixture.ts |
      | broken.fixture.ts  |
    And the answer to the first completion posted is lost
    When the shard runs with the suite's setup files and reporters
    Then each of them posted its completion

  Scenario: a before file waits for the before file ahead of it, not a skipped one
    Given a shard of these files:
      | file               | before |
      | seeding.fixture.ts | 1      |
      | reading.fixture.ts | 2      |
      | skipped.fixture.ts |        |
    When the shard runs with the suite's setup files and reporters
    Then the files completed in this order:
      | file               |
      | skipped.fixture.ts |
      | seeding.fixture.ts |
      | reading.fixture.ts |
