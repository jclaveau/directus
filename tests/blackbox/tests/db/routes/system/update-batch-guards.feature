Feature: A batch update of a system collection is checked as a single update is

  - A batch reaches its service as one change per row, and each change is
    checked as the change of a single update is; a check that spans rows sees
    every row of the batch.
  - A row created in a `Given` is named by its `as` cell, and `<name>` in a
    later cell stands for its primary key; `<run>` for a value unique to this
    run. The `as` cell is not sent.
  - A request authenticates as the admin, or as the user its `as` cell names.
    A response cell states the keys it checks.

  Scenario: a batch setting a tfa_secret is refused and writes nothing
    Given the rows of /users:
      | as  | first_name | emails                                 |
      | tfa | tfa        | [{"address": "tfa-<run>@example.com"}] |
    Then these requests get these responses:
      | request                 | response               |
      | method: PATCH           | code: 400              |+
      | path: /users            | body:                  |
      | payload:                |   errors:              |
      |   - id: <tfa>           |     - extensions:      |
      |     first_name: renamed |         reason: >-     |
      |     tfa_secret: x       |           You can't    |
      |                         |           change the   |
      |                         |           "tfa_secret" |
      |                         |           value        |
      |                         |           manually     |
      | method: GET             | code: 200              |+
      | path: /users/<tfa>      | body:                  |
      | query:                  |   data:                |
      |   fields: first_name    |     first_name: tfa    |
    # The second one reads the stored secret: sent back unchanged, it is accepted
    And on postgres the requests ran these statements:
      | request | table          | select | insert | update | delete |
      | 1       | directus_users | 2      | 0      | 0      | 0      |

  Scenario: a batch giving two users one email is refused and writes nothing
    Given the rows of /users:
      | as  | first_name | emails                                 |
      | ann | ann        | [{"address": "ann-<run>@example.com"}] |
      | bob | bob        | [{"address": "bob-<run>@example.com"}] |
    Then these requests get these responses:
      | request                            | response                        |
      | method: PATCH                      | code: 400                       |+
      | path: /users                       | body:                           |
      | payload:                           |   errors:                       |
      |   - id: <ann>                      |     - extensions:               |
      |     emails:                        |         code:                   |
      |       create:                      |           RECORD_NOT_UNIQUE     |
      |         - address: >-              |                                 |
      |             same-<run>@example.com |                                 |
      |   - id: <bob>                      |                                 |
      |     emails:                        |                                 |
      |       create:                      |                                 |
      |         - address: >-              |                                 |
      |             same-<run>@example.com |                                 |
      | method: GET                        | code: 200                       |+
      | path: /users/<ann>                 | body:                           |
      | query:                             |   data:                         |
      |   fields: emails.address           |     emails:                     |
      |                                    |       - address: >-             |
      |                                    |           ann-<run>@example.com |
      | method: GET                        | code: 200                       |+
      | path: /users/<bob>                 | body:                           |
      | query:                             |   data:                         |
      |   fields: emails.address           |     emails:                     |
      |                                    |       - address: >-             |
      |                                    |           bob-<run>@example.com |
    And on postgres the requests ran these statements:
      | request | table                    | select | insert | update | delete |
      | 1       | directus_access          | 1      | 0      | 0      | 0      |
      | 1       | directus_activity        | 0      | 2      | 0      | 0      |
      | 1       | directus_auth_events     | 0      | 1      | 0      | 0      |
      | 1       | directus_revisions       | 0      | 1      | 0      | 0      |
      | 1       | directus_user_emails     | 4      | 1      | 0      | 0      |
      | 1       | directus_user_identities | 1      | 0      | 0      | 0      |
      | 1       | directus_users           | 2      | 0      | 0      | 0      |

  Scenario: a batch naming a user its sender may not update is forbidden
    Given the rows of /users:
      | as    | first_name | emails                                   |
      | owner | owner      | [{"address": "owner-<run>@example.com"}] |
      | other | other      | [{"address": "other-<run>@example.com"}] |
    And a user who may update only their own row, as self
    Then these requests get these responses:
      | request                             | response                          |
      | as: self                            | code: 403                         |+
      | method: PATCH                       | body:                             |
      | path: /users                        |   errors:                         |
      | payload:                            |     - extensions:                 |
      |   - id: <self>                      |         code: FORBIDDEN           |
      |     first_name: renamed             |                                   |
      |   - id: <other>                     |                                   |
      |     emails:                         |                                   |
      |       create:                       |                                   |
      |         - address: >-               |                                   |
      |             owner-<run>@example.com |                                   |
      | method: GET                         | code: 200                         |+
      | path: /users/<self>                 | body:                             |
      | query:                              |   data:                           |
      |   fields: first_name                |     first_name: self              |
      | method: GET                         | code: 200                         |+
      | path: /users/<other>                | body:                             |
      | query:                              |   data:                           |
      |   fields: emails.address            |     emails:                       |
      |                                     |       - address: >-               |
      |                                     |           other-<run>@example.com |
    And on postgres the requests ran these statements:
      | request | table                | select | insert | update | delete |
      | 1       | directus_access      | 3      | 0      | 0      | 0      |
      | 1       | directus_permissions | 3      | 0      | 0      | 0      |
      | 1       | directus_policies    | 1      | 0      | 0      | 0      |
      | 1       | directus_users       | 3      | 0      | 0      | 0      |

  Scenario: a batch making a role its own parent is refused and writes nothing
    Given the rows of /roles:
      | as   | name |
      | solo | solo |
    Then these requests get these responses:
      | request             | response                   |
      | method: PATCH       | code: 400                  |+
      | path: /roles        | body:                      |
      | payload:            |   errors:                  |
      |   - id: <solo>      |     - extensions:          |
      |     parent: <solo>  |         reason: >-         |
      |                     |           A role cannot be |
      |                     |           a parent of      |
      |                     |           itself           |
      | method: GET         | code: 200                  |+
      | path: /roles/<solo> | body:                      |
      | query:              |   data:                    |
      |   fields: parent    |     parent: null           |
    And on postgres the requests ran these statements:
      | request | table          | select | insert | update | delete |
      | 1       | directus_users | 1      | 0      | 0      | 0      |

  Scenario: a batch moving a role under its own child is refused, writing nothing
    Given the rows of /roles:
      | as    | name  | parent  |
      | elder | elder |         |
      | child | child | <elder> |
    Then these requests get these responses:
      | request              | response                     |
      | method: PATCH        | code: 400                    |+
      | path: /roles         | body:                        |
      | payload:             |   errors:                    |
      |   - id: <elder>      |     - extensions:            |
      |     parent: <child>  |         reason: >-           |
      |                      |           A role cannot have |
      |                      |           a parent that is   |
      |                      |           already a          |
      |                      |           descendant of      |
      |                      |           itself             |
      | method: GET          | code: 200                    |+
      | path: /roles/<elder> | body:                        |
      | query:               |   data:                      |
      |   fields: parent     |     parent: null             |
    And on postgres the requests ran these statements:
      | request | table          | select | insert | update | delete |
      | 1       | directus_roles | 1      | 0      | 0      | 0      |
      | 1       | directus_users | 1      | 0      | 0      | 0      |

  Scenario: a batch putting two roles under each other is refused, writing nothing
    Given the rows of /roles:
      | as    | name  |
      | left  | left  |
      | right | right |
    Then these requests get these responses:
      | request              | response                     |
      | method: PATCH        | code: 400                    |+
      | path: /roles         | body:                        |
      | payload:             |   errors:                    |
      |   - id: <left>       |     - extensions:            |
      |     parent: <right>  |         reason: >-           |
      |   - id: <right>      |           A role cannot have |
      |     parent: <left>   |           a parent that is   |
      |                      |           already a          |
      |                      |           descendant of      |
      |                      |           itself             |
      | method: GET          | code: 200                    |+
      | path: /roles/<left>  | body:                        |
      | query:               |   data:                      |
      |   fields: parent     |     parent: null             |
      | method: GET          | code: 200                    |+
      | path: /roles/<right> | body:                        |
      | query:               |   data:                      |
      |   fields: parent     |     parent: null             |
    And on postgres the requests ran these statements:
      | request | table          | select | insert | update | delete |
      | 1       | directus_users | 1      | 0      | 0      | 0      |

  Scenario: a batch closing a loop through three roles is refused, writing nothing
    Given the rows of /roles:
      | as     | name   |
      | first  | first  |
      | second | second |
      | third  | third  |
    Then these requests get these responses:
      | request               | response                     |
      | method: PATCH         | code: 400                    |+
      | path: /roles          | body:                        |
      | payload:              |   errors:                    |
      |   - id: <first>       |     - extensions:            |
      |     parent: <second>  |         reason: >-           |
      |   - id: <second>      |           A role cannot have |
      |     parent: <third>   |           a parent that is   |
      |   - id: <third>       |           already a          |
      |     parent: <first>   |           descendant of      |
      |                       |           itself             |
      | method: GET           | code: 200                    |+
      | path: /roles/<first>  | body:                        |
      | query:                |   data:                      |
      |   fields: parent      |     parent: null             |
      | method: GET           | code: 200                    |+
      | path: /roles/<second> | body:                        |
      | query:                |   data:                      |
      |   fields: parent      |     parent: null             |
      | method: GET           | code: 200                    |+
      | path: /roles/<third>  | body:                        |
      | query:                |   data:                      |
      |   fields: parent      |     parent: null             |
    And on postgres the requests ran these statements:
      | request | table          | select | insert | update | delete |
      | 1       | directus_users | 1      | 0      | 0      | 0      |

  Scenario: a batch moving a role under its child while freeing the child is applied
    Given the rows of /roles:
      | as    | name  | parent  |
      | elder | elder |         |
      | child | child | <elder> |
    Then these requests get these responses:
      | request              | response            |
      | method: PATCH        | code: 200           |+
      | path: /roles         |                     |
      | payload:             |                     |
      |   - id: <elder>      |                     |
      |     parent: <child>  |                     |
      |   - id: <child>      |                     |
      |     parent: null     |                     |
      | method: GET          | code: 200           |+
      | path: /roles/<elder> | body:               |
      | query:               |   data:             |
      |   fields: parent     |     parent: <child> |
      | method: GET          | code: 200           |+
      | path: /roles/<child> | body:               |
      | query:               |   data:             |
      |   fields: parent     |     parent: null    |
    And on postgres the requests ran these statements:
      | request | table              | select | insert | update | delete |
      | 1       | directus_access    | 3      | 0      | 0      | 0      |
      | 1       | directus_activity  | 0      | 1      | 0      | 0      |
      | 1       | directus_revisions | 0      | 1      | 0      | 0      |
      | 1       | directus_roles     | 5      | 0      | 1      | 0      |
      | 1       | directus_users     | 4      | 0      | 0      | 0      |

  Scenario: a batch setting an invalid ip_access on a policy is refused
    Given the rows of /policies:
      | as     | name   |
      | fenced | fenced |
    Then these requests get these responses:
      | request                  | response                    |
      | method: PATCH            | code: 400                   |+
      | path: /policies          | body:                       |
      | payload:                 |   errors:                   |
      |   - id: <fenced>         |     - extensions:           |
      |     ip_access:           |         reason: >-          |
      |       - not-an-ip        |           IP Access         |
      |                          |           contains an       |
      |                          |           incorrect value.  |
      |                          |           Valid values are: |
      |                          |           IP addresses, IP  |
      |                          |           ranges and CIDR   |
      |                          |           blocks            |
      | method: GET              | code: 200                   |+
      | path: /policies/<fenced> | body:                       |
      | query:                   |   data:                     |
      |   fields: ip_access      |     ip_access: null         |
    And on postgres the requests ran these statements:
      | request | table          | select | insert | update | delete |
      | 1       | directus_users | 1      | 0      | 0      | 0      |

  Scenario: a batch giving two translations one key and language is refused
    Given the rows of /translations:
      | as    | key         | language | value |
      | first | first-<run> | en-US    | one   |
      | other | other-<run> | en-US    | two   |
    Then these requests get these responses:
      | request                     | response                |
      | method: PATCH               | code: 400               |+
      | path: /translations         | body:                   |
      | payload:                    |   errors:               |
      |   - id: <first>             |     - extensions:       |
      |     key: same-<run>         |         reason: >-      |
      |   - id: <other>             |           Duplicate key |
      |     key: same-<run>         |           and language  |
      |                             |           combination   |
      | method: GET                 | code: 200               |+
      | path: /translations/<first> | body:                   |
      | query:                      |   data:                 |
      |   fields: key               |     key: first-<run>    |
      | method: GET                 | code: 200               |+
      | path: /translations/<other> | body:                   |
      | query:                      |   data:                 |
      |   fields: key               |     key: other-<run>    |
    And on postgres the requests ran these statements:
      | request | table                 | select | insert | update | delete |
      | 1       | directus_translations | 3      | 0      | 0      | 0      |
      | 1       | directus_users        | 1      | 0      | 0      | 0      |

  Scenario: a batch giving a version the reserved key "main" is refused
    Given the rows of /items/test_batch_guards_versioned:
      | as      | title   |
      | article | article |
    And the rows of /versions:
      | as    | key   | name  | collection                  | item        |
      | draft | draft | draft | test_batch_guards_versioned | "<article>" |
    Then these requests get these responses:
      | request                 | response                   |
      | method: PATCH           | code: 400                  |+
      | path: /versions         | body:                      |
      | payload:                |   errors:                  |
      |   - id: <draft>         |     - extensions:          |
      |     key: main           |         reason: >-         |
      |                         |           "main" is a      |
      |                         |           reserved version |
      |                         |           key              |
      | method: GET             | code: 200                  |+
      | path: /versions/<draft> | body:                      |
      | query:                  |   data:                    |
      |   fields: key           |     key: draft             |
    And on postgres the requests ran these statements:
      | request | table          | select | insert | update | delete |
      | 1       | directus_users | 1      | 0      | 0      | 0      |

  Scenario: a batch giving two versions of one item the same key is refused
    Given the rows of /items/test_batch_guards_versioned:
      | as     | title  |
      | report | report |
    And the rows of /versions:
      | as      | key     | name    | collection                  | item       |
      | draft-a | draft-a | draft-a | test_batch_guards_versioned | "<report>" |
      | draft-b | draft-b | draft-b | test_batch_guards_versioned | "<report>" |
    Then these requests get these responses:
      | request                   | response                                |
      | method: PATCH             | code: 422                               |+
      | path: /versions           | body:                                   |
      | payload:                  |   errors:                               |
      |   - id: <draft-a>         |     - extensions:                       |
      |     key: final            |         reason: >-                      |
      |   - id: <draft-b>         |           Cannot update multiple        |
      |     key: final            |           versions on "<report>" in     |
      |                           |           collection                    |
      |                           |           "test_batch_guards_versioned" |
      |                           |           to the same key "final"       |
      | method: GET               | code: 200                               |+
      | path: /versions/<draft-a> | body:                                   |
      | query:                    |   data:                                 |
      |   fields: key             |     key: draft-a                        |
      | method: GET               | code: 200                               |+
      | path: /versions/<draft-b> | body:                                   |
      | query:                    |   data:                                 |
      |   fields: key             |     key: draft-b                        |
    And on postgres the requests ran these statements:
      | request | table             | select | insert | update | delete |
      | 1       | directus_users    | 1      | 0      | 0      | 0      |
      | 1       | directus_versions | 3      | 0      | 0      | 0      |

  Scenario: a batch moving an address to a user while freeing it is applied
    Given the rows of /users:
      | as  | first_name | emails                                                   |
      | ann | ann        | [{"address": "ann-<run>@example.com", "contact": true},  |+
      |     |            |  {"address": "spare-<run>@example.com", "id": "<run>"}]  |
      | bob | bob        | [{"address": "bob-<run>@example.com"}]                   |+
    Then these requests get these responses:
      | request                             | response                          |
      | method: PATCH                       | code: 200                         |+
      | path: /users                        |                                   |
      | payload:                            |                                   |
      |   - id: <ann>                       |                                   |
      |     emails:                         |                                   |
      |       delete:                       |                                   |
      |         - <run>                     |                                   |
      |   - id: <bob>                       |                                   |
      |     emails:                         |                                   |
      |       create:                       |                                   |
      |         - address: >-               |                                   |
      |             spare-<run>@example.com |                                   |
      | method: GET                         | code: 200                         |+
      | path: /users/<ann>                  | body:                             |
      | query:                              |   data:                           |
      |   fields: emails.address            |     emails:                       |
      |                                     |       - address: >-               |
      |                                     |           ann-<run>@example.com   |
      | method: GET                         | code: 200                         |+
      | path: /users/<bob>                  | body:                             |
      | query:                              |   data:                           |
      |   fields: emails.address            |     emails:                       |
      |   deep:                             |       - address: >-               |
      |     emails:                         |           bob-<run>@example.com   |
      |       _sort: address                |       - address: >-               |
      |                                     |           spare-<run>@example.com |
    And on postgres the requests ran these statements:
      | request | table                    | select | insert | update | delete |
      | 1       | directus_access          | 3      | 0      | 0      | 0      |
      | 1       | directus_activity        | 0      | 4      | 0      | 0      |
      | 1       | directus_auth_events     | 0      | 2      | 0      | 0      |
      | 1       | directus_revisions       | 0      | 1      | 0      | 0      |
      | 1       | directus_user_emails     | 7      | 1      | 0      | 1      |
      | 1       | directus_user_identities | 4      | 0      | 0      | 0      |
      | 1       | directus_users           | 4      | 0      | 0      | 0      |

  Scenario: a batch moving a translation key to a row while freeing it is applied
    Given the rows of /translations:
      | as    | key         | language | value |
      | first | first-<run> | en-US    | one   |
      | other | other-<run> | en-US    | two   |
    Then these requests get these responses:
      | request                     | response             |
      | method: PATCH               | code: 200            |+
      | path: /translations         |                      |
      | payload:                    |                      |
      |   - id: <first>             |                      |
      |     key: new-<run>          |                      |
      |   - id: <other>             |                      |
      |     key: first-<run>        |                      |
      | method: GET                 | code: 200            |+
      | path: /translations/<first> | body:                |
      | query:                      |   data:              |
      |   fields: key               |     key: new-<run>   |
      | method: GET                 | code: 200            |+
      | path: /translations/<other> | body:                |
      | query:                      |   data:              |
      |   fields: key               |     key: first-<run> |
    And on postgres the requests ran these statements:
      | request | table                 | select | insert | update | delete |
      | 1       | directus_activity     | 0      | 1      | 0      | 0      |
      | 1       | directus_revisions    | 0      | 1      | 0      | 0      |
      | 1       | directus_translations | 6      | 0      | 1      | 0      |
      | 1       | directus_users        | 1      | 0      | 0      | 0      |

  Scenario: a batch moving a version key to a version while freeing it is applied
    Given the rows of /items/test_batch_guards_versioned:
      | as    | title |
      | essay | essay |
    And the rows of /versions:
      | as      | key     | name    | collection                  | item      |
      | draft-a | draft-a | draft-a | test_batch_guards_versioned | "<essay>" |
      | draft-b | draft-b | draft-b | test_batch_guards_versioned | "<essay>" |
    Then these requests get these responses:
      | request                   | response         |
      | method: PATCH             | code: 200        |+
      | path: /versions           |                  |
      | payload:                  |                  |
      |   - id: <draft-a>         |                  |
      |     key: draft-c          |                  |
      |   - id: <draft-b>         |                  |
      |     key: draft-a          |                  |
      | method: GET               | code: 200        |+
      | path: /versions/<draft-a> | body:            |
      | query:                    |   data:          |
      |   fields: key             |     key: draft-c |
      | method: GET               | code: 200        |+
      | path: /versions/<draft-b> | body:            |
      | query:                    |   data:          |
      |   fields: key             |     key: draft-a |
    And on postgres the requests ran these statements:
      | request | table              | select | insert | update | delete |
      | 1       | directus_activity  | 0      | 1      | 0      | 0      |
      | 1       | directus_revisions | 0      | 1      | 0      | 0      |
      | 1       | directus_users     | 1      | 0      | 0      | 0      |
      | 1       | directus_versions  | 6      | 0      | 1      | 0      |

  Scenario: a batch giving translations keys that join alike is applied
    Given the rows of /translations:
      | as    | key         | language | value |
      | first | first-<run> | US       | one   |
      | other | other-<run> | en-US    | two   |
    Then these requests get these responses:
      | request                     | response            |
      | method: PATCH               | code: 200           |+
      | path: /translations         |                     |
      | payload:                    |                     |
      |   - id: <first>             |                     |
      |     key: x-<run>-en         |                     |
      |   - id: <other>             |                     |
      |     key: x-<run>            |                     |
      | method: GET                 | code: 200           |+
      | path: /translations/<first> | body:               |
      | query:                      |   data:             |
      |   fields: key,language      |     key: x-<run>-en |
      |                             |     language: US    |
      | method: GET                 | code: 200           |+
      | path: /translations/<other> | body:               |
      | query:                      |   data:             |
      |   fields: key,language      |     key: x-<run>    |
      |                             |     language: en-US |
    And on postgres the requests ran these statements:
      | request | table                 | select | insert | update | delete |
      | 1       | directus_activity     | 0      | 1      | 0      | 0      |
      | 1       | directus_revisions    | 0      | 1      | 0      | 0      |
      | 1       | directus_translations | 6      | 0      | 1      | 0      |
      | 1       | directus_users        | 1      | 0      | 0      | 0      |

  Scenario: a batch looping two roles through an upper-cased id is refused
    Given the rows of /roles:
      | as    | name  |
      | left  | left  |
      | right | right |
    Then these requests get these responses:
      | request                   | response                     |
      | method: PATCH             | code: 400                    |+
      | path: /roles              | body:                        |
      | payload:                  |   errors:                    |
      |   - id: <left>            |     - extensions:            |
      |     parent: <right:upper> |         reason: >-           |
      |   - id: <right>           |           A role cannot have |
      |     parent: <left>        |           a parent that is   |
      |                           |           already a          |
      |                           |           descendant of      |
      |                           |           itself             |
      | method: GET               | code: 200                    |+
      | path: /roles/<left>       | body:                        |
      | query:                    |   data:                      |
      |   fields: parent          |     parent: null             |
      | method: GET               | code: 200                    |+
      | path: /roles/<right>      | body:                        |
      | query:                    |   data:                      |
      |   fields: parent          |     parent: null             |
    And on postgres the requests ran these statements:
      | request | table          | select | insert | update | delete |
      | 1       | directus_users | 1      | 0      | 0      | 0      |

  Scenario: a batch making a role its own parent in upper case is refused
    Given the rows of /roles:
      | as   | name |
      | solo | solo |
    Then these requests get these responses:
      | request                  | response                   |
      | method: PATCH            | code: 400                  |+
      | path: /roles             | body:                      |
      | payload:                 |   errors:                  |
      |   - id: <solo>           |     - extensions:          |
      |     parent: <solo:upper> |         reason: >-         |
      |                          |           A role cannot be |
      |                          |           a parent of      |
      |                          |           itself           |
      | method: GET              | code: 200                  |+
      | path: /roles/<solo>      | body:                      |
      | query:                   |   data:                    |
      |   fields: parent         |     parent: null           |
    And on postgres the requests ran these statements:
      | request | table          | select | insert | update | delete |
      | 1       | directus_users | 1      | 0      | 0      | 0      |
