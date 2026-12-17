Feature: Extension settings rows are rewritten, toggled and removed

  - A request authenticates as the admin. `<run>` stands for a value unique to
    the scenario. A response cell states the keys it checks.
  - `/extension-settings-probe` is a harness endpoint loaded as a package
    dependency of the instance. It answers with its own settings row, plants a
    registry row for a folder no extension holds, and reads a planted row back,
    null once it is gone. It also makes a `tmp-<run>` folder holding a `kept`
    file in the instance's working directory, lists its files, null once it is
    gone, and removes it.
  - The instance keeps its marketplace extensions in `./extensions/.registry`,
    so a row's folder `../../tmp-<run>` names that `tmp-<run>` folder.
  - An extension update answers once the extensions are reloaded. A request
    marked `eventually` is sent again until its response matches, for up to
    ten seconds: the probe answers only once the extensions are loaded.

  Scenario: a GraphQL update of an extension answers with its settings
    Given these requests are sent:
      | request                                       | response  |
      | method: POST                                  | code: 200 |+
      | path: /extension-settings-probe/registry-rows |           |
      | payload:                                      |           |
      |   folder: probe-graphql-<run>                 |           |
      | remember: registry_row                        |           |
      | eventually: true                              |           |
    Then these requests get these responses:
      | request                                          | response                    |
      | method: POST                                     | code: 200                   |+
      | path: /graphql/system                            | body:                       |
      | payload:                                         |   data:                     |
      |   query: >-                                      |     update_extensions_item: |
      |     mutation {                                   |       bundle: null          |
      |     update_extensions_item(id: "<registry_row>", |       meta:                 |
      |     data: { meta: { enabled: false } })          |         enabled: false      |
      |     { bundle meta { enabled } } }                |                             |

  Scenario: uninstalling a registry extension removes its settings row
    Given these requests are sent:
      | request                                       | response  |
      | method: POST                                  | code: 200 |+
      | path: /extension-settings-probe/registry-rows |           |
      | payload:                                      |           |
      |   folder: probe-uninstalled-<run>             |           |
      | remember: registry_row                        |           |
      | eventually: true                              |           |
    Then these requests get these responses:
      | request                                                      | response     |
      | method: DELETE                                               | code: 204    |+
      | path: /extensions/registry/uninstall/<registry_row>          |              |
      | method: GET                                                  | code: 200    |+
      | path: /extension-settings-probe/registry-rows/<registry_row> | body:        |
      | eventually: true                                             |   data: null |

  Scenario: deleting an extension by its key removes its settings row
    Given these requests are sent:
      | request                                       | response  |
      | method: POST                                  | code: 200 |+
      | path: /extension-settings-probe/registry-rows |           |
      | payload:                                      |           |
      |   folder: probe-deleted-<run>                 |           |
      | remember: registry_row                        |           |
      | eventually: true                              |           |
    Then these requests get these responses:
      | request                                                      | response     |
      | method: DELETE                                               | code: 204    |+
      | path: /extensions/<registry_row>                             |              |
      | method: GET                                                  | code: 200    |+
      | path: /extension-settings-probe/registry-rows/<registry_row> | body:        |
      | eventually: true                                             |   data: null |

  Scenario: an endpoint answers as its extension was just toggled
    Given these requests are sent:
      | request                         | response           |
      | method: GET                     | code: 200          |+
      | path: /extension-settings-probe | body:              |
      | remember: probe                 |   data:            |
      | eventually: true                |                    |
      |                                 |     source: module |
    Then these requests get these responses:
      | request                         | response                          |
      | method: PATCH                   | code: 200                         |+
      | path: /extensions/<probe>       | body:                             |
      | payload:                        |   data:                           |
      |   meta:                         |     meta:                         |
      |     enabled: false              |       enabled: false              |
      | method: GET                     | code: 404                         |+
      | path: /extension-settings-probe | body:                             |
      |                                 |   errors:                         |
      |                                 |     - message: >-                 |
      |                                 |         Route                     |
      |                                 |         /extension-settings-probe |
      |                                 |         doesn't exist.            |
      | method: PATCH                   | code: 200                         |+
      | path: /extensions/<probe>       | body:                             |
      | payload:                        |   data:                           |
      |   meta:                         |     meta:                         |
      |     enabled: true               |       enabled: true               |
      | method: GET                     | code: 200                         |+
      | path: /extension-settings-probe | body:                             |
      |                                 |   data:                           |
      |                                 |     id: <probe>                   |

  Scenario: an uninstall refuses a folder that is not one plain name
    Given these requests are sent:
      | request                                       | response  |
      | method: POST                                  | code: 200 |+
      | path: /extension-settings-probe/folders       |           |
      | payload:                                      |           |
      |   name: tmp-<run>                             |           |
      | eventually: true                              |           |
      | method: POST                                  | code: 200 |+
      | path: /extension-settings-probe/registry-rows |           |
      | payload:                                      |           |
      |   folder: ../../tmp-<run>                     |           |
      | remember: row                                 |           |
    Then these requests get these responses:
      | request                                             | response                  |
      | method: DELETE                                      | code: 400                 |+
      | path: /extensions/registry/uninstall/<row>          | body:                     |
      |                                                     |   errors:                 |
      |                                                     |     - message: >-         |
      |                                                     |         Invalid payload.  |
      |                                                     |         Extension folder  |
      |                                                     |         "../../tmp-<run>" |
      |                                                     |         must be one       |
      |                                                     |         folder name.      |
      |                                                     |       extensions:         |
      |                                                     |         code: >-          |
      |                                                     |           INVALID_PAYLOAD |
      | method: GET                                         | code: 200                 |+
      | path: /extension-settings-probe/folders/tmp-<run>   | body:                     |
      |                                                     |   data:                   |
      |                                                     |     files:                |
      |                                                     |       - kept              |
      | method: GET                                         | code: 200                 |+
      | path: /extension-settings-probe/registry-rows/<row> | body:                     |
      |                                                     |   data:                   |
      |                                                     |     folder: >-            |
      |                                                     |       ../../tmp-<run>     |
      | method: DELETE                                      | code: 204                 |+
      | path: /extensions/<row>                             |                           |
      | method: DELETE                                      | code: 200                 |+
      | path: /extension-settings-probe/folders/tmp-<run>   |                           |

  Scenario: an extension update refuses a folder that is not one plain name
    Given these requests are sent:
      | request                                       | response  |
      | method: POST                                  | code: 200 |+
      | path: /extension-settings-probe/registry-rows |           |
      | payload:                                      |           |
      |   folder: probe-renamed-<run>                 |           |
      | remember: row                                 |           |
      | eventually: true                              |           |
    Then these requests get these responses:
      | request                                             | response                  |
      | method: PATCH                                       | code: 400                 |+
      | path: /extensions/<row>                             | body:                     |
      | payload:                                            |   errors:                 |
      |   meta:                                             |     - message: >-         |
      |     folder: ../tmp-<run>                            |         Invalid payload.  |
      |                                                     |         Extension folder  |
      |                                                     |         "../tmp-<run>"    |
      |                                                     |         must be one       |
      |                                                     |         folder name.      |
      |                                                     |       extensions:         |
      |                                                     |         code: >-          |
      |                                                     |           INVALID_PAYLOAD |
      | method: GET                                         | code: 200                 |+
      | path: /extension-settings-probe/registry-rows/<row> | body:                     |
      |                                                     |   data:                   |
      |                                                     |     folder: >-            |
      |                                                     |       probe-renamed-<run> |
      | method: DELETE                                      | code: 204                 |+
      | path: /extensions/<row>                             |                           |

  Scenario: an extension update accepts the folder its row already holds
    Given these requests are sent:
      | request                                       | response  |
      | method: POST                                  | code: 200 |+
      | path: /extension-settings-probe/registry-rows |           |
      | payload:                                      |           |
      |   folder: '@acme/chart-<run>'                 |           |
      | remember: row                                 |           |
      | eventually: true                              |           |
    Then these requests get these responses:
      | request                         | response                          |
      | method: PATCH                   | code: 200                         |+
      | path: /extensions/<row>         | body:                             |
      | payload:                        |   data:                           |
      |   meta:                         |     meta:                         |
      |     enabled: false              |       enabled: false              |
      |     folder: '@acme/chart-<run>' |       folder: '@acme/chart-<run>' |
      | method: DELETE                  | code: 204                         |+
      | path: /extensions/<row>         |                                   |

  Scenario: an extension update refuses a folder another row holds
    Given these requests are sent:
      | request                                       | response  |
      | method: POST                                  | code: 200 |+
      | path: /extension-settings-probe/registry-rows |           |
      | payload:                                      |           |
      |   folder: chart-<run>                         |           |
      | remember: row                                 |           |
      | eventually: true                              |           |
      | method: POST                                  | code: 200 |+
      | path: /extension-settings-probe/registry-rows |           |
      | payload:                                      |           |
      |   folder: map-<run>                           |           |
      | remember: other_row                           |           |
    Then these requests get these responses:
      | request                                             | response                  |
      | method: PATCH                                       | code: 400                 |+
      | path: /extensions/<row>                             | body:                     |
      | payload:                                            |   errors:                 |
      |   meta:                                             |     - message: >-         |
      |     folder: map-<run>                               |         Invalid payload.  |
      |                                                     |         Extension folder  |
      |                                                     |         "map-<run>" is    |
      |                                                     |         already held by   |
      |                                                     |         another           |
      |                                                     |         extension.        |
      |                                                     |       extensions:         |
      |                                                     |         code: >-          |
      |                                                     |           INVALID_PAYLOAD |
      | method: GET                                         | code: 200                 |+
      | path: /extension-settings-probe/registry-rows/<row> | body:                     |
      |                                                     |   data:                   |
      |                                                     |     folder: >-            |
      |                                                     |       chart-<run>         |
      | method: DELETE                                      | code: 204                 |+
      | path: /extensions/<row>                             |                           |
      | method: DELETE                                      | code: 204                 |+
      | path: /extensions/<other_row>                       |                           |
