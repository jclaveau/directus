Feature: A relational alias is created once a relation names it

  - A request authenticates as the admin. A response cell states the keys it
    checks.
  - A relational alias (special o2m, m2m, m2a, translations or files) no
    directus_relations row names in one_collection and one_field is read as a
    column, and every read of its collection then answers 500 on a column the
    table does not hold (#381). Each scenario holds collections of its own.

  Scenario: an o2m alias created after the relation naming it reads back
    Given these requests are sent:
      | request                           | response  |
      | method: POST                      | code: 200 |+
      | path: /collections                |           |
      | payload:                          |           |
      |   collection: order_owner         |           |
      |   schema: {}                      |           |
      |   meta: {}                        |           |
      |   fields:                         |           |
      |     - field: id                   |           |
      |       type: integer               |           |
      |       schema:                     |           |
      |         is_primary_key: true      |           |
      |         has_auto_increment: true  |           |
      | method: POST                      | code: 200 |+
      | path: /collections                |           |
      | payload:                          |           |
      |   collection: order_item          |           |
      |   schema: {}                      |           |
      |   meta: {}                        |           |
      |   fields:                         |           |
      |     - field: id                   |           |
      |       type: integer               |           |
      |       schema:                     |           |
      |         is_primary_key: true      |           |
      |         has_auto_increment: true  |           |
      |     - field: owner                |           |
      |       type: integer               |           |
      |       schema: {}                  |           |
      |       meta: {}                    |           |
      | method: POST                      | code: 200 |+
      | path: /relations                  |           |
      | payload:                          |           |
      |   collection: order_item          |           |
      |   field: owner                    |           |
      |   related_collection: order_owner |           |
      |   meta:                           |           |
      |     one_field: owned_items        |           |
    Then these requests get these responses:
      | request                               | response                    |
      | method: POST                          | code: 200                   |+
      | path: /fields/order_owner             |                             |
      | payload:                              |                             |
      |   field: owned_items                  |                             |
      |   type: alias                         |                             |
      |   meta:                               |                             |
      |     special:                          |                             |
      |       - o2m                           |                             |
      |     interface: list-o2m               |                             |
      | method: GET                           | code: 200                   |+
      | path: /fields/order_owner/owned_items | body:                       |
      |                                       |   data:                     |
      |                                       |     collection: order_owner |
      |                                       |     field: owned_items      |
      |                                       |     type: alias             |
      |                                       |     meta:                   |
      |                                       |       special:              |
      |                                       |         - o2m               |
      | method: GET                           | code: 200                   |+
      | path: /items/order_owner              | body:                       |
      | query:                                |   data: []                  |
      |   fields:                             |                             |
      |     - id                              |                             |
      |     - owned_items                     |                             |

  Scenario: an o2m alias no relation names yet is refused, and leaves no field
    Given these requests are sent:
      | request                          | response  |
      | method: POST                     | code: 200 |+
      | path: /collections               |           |
      | payload:                         |           |
      |   collection: first_owner        |           |
      |   schema: {}                     |           |
      |   meta: {}                       |           |
      |   fields:                        |           |
      |     - field: id                  |           |
      |       type: integer              |           |
      |       schema:                    |           |
      |         is_primary_key: true     |           |
      |         has_auto_increment: true |           |
    Then these requests get these responses:
      | request                               | response                        |
      | method: POST                          | code: 400                       |+
      | path: /fields/first_owner             | body:                           |
      | payload:                              |   errors:                       |
      |   field: owned_items                  |     - message: >-               |
      |   type: alias                         |         Invalid payload.        |
      |   meta:                               |         Field "owned_items" of  |
      |     special:                          |         "first_owner" is an o2m |
      |       - o2m                           |         alias no relation names |
      |     interface: list-o2m               |         in one_field.           |
      | method: GET                           | code: 403                       |+
      | path: /fields/first_owner/owned_items |                                 |
      | method: GET                           | code: 200                       |+
      | path: /items/first_owner              | body:                           |
      | query:                                |   data: []                      |
      |   fields:                             |                                 |
      |     - id                              |                                 |

  Scenario: deleting a relation deletes its one_field alias and fires fields.delete
    Given these requests are sent:
      | request                            | response  |
      | method: POST                       | code: 200 |+
      | path: /collections                 |           |
      | payload:                           |           |
      |   collection: delete_owner         |           |
      |   schema: {}                       |           |
      |   meta: {}                         |           |
      |   fields:                          |           |
      |     - field: id                    |           |
      |       type: integer                |           |
      |       schema:                      |           |
      |         is_primary_key: true       |           |
      |         has_auto_increment: true   |           |
      | method: POST                       | code: 200 |+
      | path: /collections                 |           |
      | payload:                           |           |
      |   collection: delete_item          |           |
      |   schema: {}                       |           |
      |   meta: {}                         |           |
      |   fields:                          |           |
      |     - field: id                    |           |
      |       type: integer                |           |
      |       schema:                      |           |
      |         is_primary_key: true       |           |
      |         has_auto_increment: true   |           |
      |     - field: owner                 |           |
      |       type: integer                |           |
      |       schema: {}                   |           |
      |       meta: {}                     |           |
      | method: POST                       | code: 200 |+
      | path: /relations                   |           |
      | payload:                           |           |
      |   collection: delete_item          |           |
      |   field: owner                     |           |
      |   related_collection: delete_owner |           |
      |   meta:                            |           |
      |     one_field: owned_items         |           |
      | method: POST                       | code: 200 |+
      | path: /fields/delete_owner         |           |
      | payload:                           |           |
      |   field: owned_items               |           |
      |   type: alias                      |           |
      |   meta:                            |           |
      |     special:                       |           |
      |       - o2m                        |           |
      |     interface: list-o2m            |           |
    Then these requests get these responses:
      | request                                        | response         |
      | method: DELETE                                 | code: 204        |+
      | path: /relations/delete_item/owner             |                  |
      | method: GET                                    | code: 403        |+
      | path: /fields/delete_owner/owned_items         |                  |
      | method: GET                                    | code: 200        |+
      | path: /items/delete_owner                      | body:            |
      | query:                                         |   data: []       |
      |   fields:                                      |                  |
      |     - id                                       |                  |
      | method: GET                                    | code: 200        |+
      | path: /items/tests_extensions_log              | body:            |
      | eventually: true                               |                  |
      | query:                                         |   data:          |
      |   filter:                                      |     - value: '1' |
      |     key:                                       |                  |
      |       _eq: >-                                  |                  |
      |         fields.delete/delete_owner/owned_items |                  |
      |   fields:                                      |                  |
      |     - value                                    |                  |
      |   limit: 1                                     |                  |

  Scenario: renaming one_field renames the o2m alias it named
    Given these requests are sent:
      | request                            | response  |
      | method: POST                       | code: 200 |+
      | path: /collections                 |           |
      | payload:                           |           |
      |   collection: rename_owner         |           |
      |   schema: {}                       |           |
      |   meta: {}                         |           |
      |   fields:                          |           |
      |     - field: id                    |           |
      |       type: integer                |           |
      |       schema:                      |           |
      |         is_primary_key: true       |           |
      |         has_auto_increment: true   |           |
      | method: POST                       | code: 200 |+
      | path: /collections                 |           |
      | payload:                           |           |
      |   collection: rename_item          |           |
      |   schema: {}                       |           |
      |   meta: {}                         |           |
      |   fields:                          |           |
      |     - field: id                    |           |
      |       type: integer                |           |
      |       schema:                      |           |
      |         is_primary_key: true       |           |
      |         has_auto_increment: true   |           |
      |     - field: owner                 |           |
      |       type: integer                |           |
      |       schema: {}                   |           |
      |       meta: {}                     |           |
      | method: POST                       | code: 200 |+
      | path: /relations                   |           |
      | payload:                           |           |
      |   collection: rename_item          |           |
      |   field: owner                     |           |
      |   related_collection: rename_owner |           |
      |   meta:                            |           |
      |     one_field: owned_items         |           |
      | method: POST                       | code: 200 |+
      | path: /fields/rename_owner         |           |
      | payload:                           |           |
      |   field: owned_items               |           |
      |   type: alias                      |           |
      |   meta:                            |           |
      |     special:                       |           |
      |       - o2m                        |           |
      |     interface: list-o2m            |           |
    Then these requests get these responses:
      | request                                | response                     |
      | method: PATCH                          | code: 200                    |+
      | path: /relations/rename_item/owner     |                              |
      | payload:                               |                              |
      |   meta:                                |                              |
      |     one_field: kept_items              |                              |
      | method: GET                            | code: 200                    |+
      | path: /fields/rename_owner/kept_items  | body:                        |
      |                                        |   data:                      |
      |                                        |     collection: rename_owner |
      |                                        |     field: kept_items        |
      |                                        |     type: alias              |
      |                                        |     meta:                    |
      |                                        |       special:               |
      |                                        |         - o2m                |
      | method: GET                            | code: 403                    |+
      | path: /fields/rename_owner/owned_items |                              |
      | method: GET                            | code: 200                    |+
      | path: /items/rename_owner              | body:                        |
      | query:                                 |   data: []                   |
      |   fields:                              |                              |
      |     - id                               |                              |
      |     - kept_items                       |                              |

  Scenario: unsetting one_field deletes the o2m alias it named
    Given these requests are sent:
      | request                           | response  |
      | method: POST                      | code: 200 |+
      | path: /collections                |           |
      | payload:                          |           |
      |   collection: unset_owner         |           |
      |   schema: {}                      |           |
      |   meta: {}                        |           |
      |   fields:                         |           |
      |     - field: id                   |           |
      |       type: integer               |           |
      |       schema:                     |           |
      |         is_primary_key: true      |           |
      |         has_auto_increment: true  |           |
      | method: POST                      | code: 200 |+
      | path: /collections                |           |
      | payload:                          |           |
      |   collection: unset_item          |           |
      |   schema: {}                      |           |
      |   meta: {}                        |           |
      |   fields:                         |           |
      |     - field: id                   |           |
      |       type: integer               |           |
      |       schema:                     |           |
      |         is_primary_key: true      |           |
      |         has_auto_increment: true  |           |
      |     - field: owner                |           |
      |       type: integer               |           |
      |       schema: {}                  |           |
      |       meta: {}                    |           |
      | method: POST                      | code: 200 |+
      | path: /relations                  |           |
      | payload:                          |           |
      |   collection: unset_item          |           |
      |   field: owner                    |           |
      |   related_collection: unset_owner |           |
      |   meta:                           |           |
      |     one_field: owned_items        |           |
      | method: POST                      | code: 200 |+
      | path: /fields/unset_owner         |           |
      | payload:                          |           |
      |   field: owned_items              |           |
      |   type: alias                     |           |
      |   meta:                           |           |
      |     special:                      |           |
      |       - o2m                       |           |
      |     interface: list-o2m           |           |
    Then these requests get these responses:
      | request                               | response   |
      | method: PATCH                         | code: 200  |+
      | path: /relations/unset_item/owner     |            |
      | payload:                              |            |
      |   meta:                               |            |
      |     one_field: null                   |            |
      | method: GET                           | code: 403  |+
      | path: /fields/unset_owner/owned_items |            |
      | method: GET                           | code: 200  |+
      | path: /items/unset_owner              | body:      |
      | query:                                |   data: [] |
      |   fields:                             |            |
      |     - id                              |            |

  Scenario: renaming one_field to a field of the collection is refused
    Given these requests are sent:
      | request                                 | response  |
      | method: POST                            | code: 200 |+
      | path: /collections                      |           |
      | payload:                                |           |
      |   collection: taken_field_owner         |           |
      |   schema: {}                            |           |
      |   meta: {}                              |           |
      |   fields:                               |           |
      |     - field: id                         |           |
      |       type: integer                     |           |
      |       schema:                           |           |
      |         is_primary_key: true            |           |
      |         has_auto_increment: true        |           |
      | method: POST                            | code: 200 |+
      | path: /collections                      |           |
      | payload:                                |           |
      |   collection: taken_field_item          |           |
      |   schema: {}                            |           |
      |   meta: {}                              |           |
      |   fields:                               |           |
      |     - field: id                         |           |
      |       type: integer                     |           |
      |       schema:                           |           |
      |         is_primary_key: true            |           |
      |         has_auto_increment: true        |           |
      |     - field: owner                      |           |
      |       type: integer                     |           |
      |       schema: {}                        |           |
      |       meta: {}                          |           |
      | method: POST                            | code: 200 |+
      | path: /relations                        |           |
      | payload:                                |           |
      |   collection: taken_field_item          |           |
      |   field: owner                          |           |
      |   related_collection: taken_field_owner |           |
      |   meta:                                 |           |
      |     one_field: owned_items              |           |
      | method: POST                            | code: 200 |+
      | path: /fields/taken_field_owner         |           |
      | payload:                                |           |
      |   field: owned_items                    |           |
      |   type: alias                           |           |
      |   meta:                                 |           |
      |     special:                            |           |
      |       - o2m                             |           |
      |     interface: list-o2m                 |           |
    Then these requests get these responses:
      | request                                     | response                      |
      | method: PATCH                               | code: 400                     |+
      | path: /relations/taken_field_item/owner     | body:                         |
      | payload:                                    |   errors:                     |
      |   meta:                                     |     - message: >-             |
      |     one_field: id                           |         Invalid payload.      |
      |                                             |         Field "id" of         |
      |                                             |         "taken_field_owner"   |
      |                                             |         already exists, so    |
      |                                             |         one_field cannot name |
      |                                             |         it in place of        |
      |                                             |         "owned_items".        |
      | method: GET                                 | code: 200                     |+
      | path: /fields/taken_field_owner/owned_items | body:                         |
      |                                             |   data:                       |
      |                                             |     field: owned_items        |
      | method: GET                                 | code: 200                     |+
      | path: /items/taken_field_owner              | body:                         |
      | query:                                      |   data: []                    |
      |   fields:                                   |                               |
      |     - id                                    |                               |
      |     - owned_items                           |                               |

  Scenario: renaming one_field to an alias another relation names is refused
    Given these requests are sent:
      | request                                 | response  |
      | method: POST                            | code: 200 |+
      | path: /collections                      |           |
      | payload:                                |           |
      |   collection: taken_alias_owner         |           |
      |   schema: {}                            |           |
      |   meta: {}                              |           |
      |   fields:                               |           |
      |     - field: id                         |           |
      |       type: integer                     |           |
      |       schema:                           |           |
      |         is_primary_key: true            |           |
      |         has_auto_increment: true        |           |
      | method: POST                            | code: 200 |+
      | path: /collections                      |           |
      | payload:                                |           |
      |   collection: taken_alias_item          |           |
      |   schema: {}                            |           |
      |   meta: {}                              |           |
      |   fields:                               |           |
      |     - field: id                         |           |
      |       type: integer                     |           |
      |       schema:                           |           |
      |         is_primary_key: true            |           |
      |         has_auto_increment: true        |           |
      |     - field: owner                      |           |
      |       type: integer                     |           |
      |       schema: {}                        |           |
      |       meta: {}                          |           |
      |     - field: spare_owner                |           |
      |       type: integer                     |           |
      |       schema: {}                        |           |
      |       meta: {}                          |           |
      | method: POST                            | code: 200 |+
      | path: /relations                        |           |
      | payload:                                |           |
      |   collection: taken_alias_item          |           |
      |   field: owner                          |           |
      |   related_collection: taken_alias_owner |           |
      |   meta:                                 |           |
      |     one_field: owned_items              |           |
      | method: POST                            | code: 200 |+
      | path: /fields/taken_alias_owner         |           |
      | payload:                                |           |
      |   field: owned_items                    |           |
      |   type: alias                           |           |
      |   meta:                                 |           |
      |     special:                            |           |
      |       - o2m                             |           |
      |     interface: list-o2m                 |           |
      | method: POST                            | code: 200 |+
      | path: /relations                        |           |
      | payload:                                |           |
      |   collection: taken_alias_item          |           |
      |   field: spare_owner                    |           |
      |   related_collection: taken_alias_owner |           |
      |   meta:                                 |           |
      |     one_field: spare_items              |           |
    Then these requests get these responses:
      | request                                     | response                       |
      | method: PATCH                               | code: 400                      |+
      | path: /relations/taken_alias_item/owner     | body:                          |
      | payload:                                    |   errors:                      |
      |   meta:                                     |     - message: >-              |
      |     one_field: spare_items                  |         Invalid payload.       |
      |                                             |         Alias "spare_items" of |
      |                                             |         "taken_alias_owner" is |
      |                                             |         already named by       |
      |                                             |         another relation, so   |
      |                                             |         one_field cannot name  |
      |                                             |         it in place of         |
      |                                             |         "owned_items".         |
      | method: GET                                 | code: 200                      |+
      | path: /fields/taken_alias_owner/owned_items | body:                          |
      |                                             |   data:                        |
      |                                             |     field: owned_items         |
      | method: GET                                 | code: 200                      |+
      | path: /items/taken_alias_owner              | body:                          |
      | query:                                      |   data: []                     |
      |   fields:                                   |                                |
      |     - id                                    |                                |
      |     - owned_items                           |                                |

  Scenario: a collection created with an o2m alias no relation names is refused
    Then these requests get these responses:
      | request                          | response                         |
      | method: POST                     | code: 400                        |+
      | path: /collections               | body:                            |
      | payload:                         |   errors:                        |
      |   collection: inline_owner       |     - message: >-                |
      |   schema: {}                     |         Invalid payload.         |
      |   meta: {}                       |         Field "owned_items" of   |
      |   fields:                        |         "inline_owner" is a      |
      |     - field: id                  |         relational alias no      |
      |       type: integer              |         relation names in        |
      |       schema:                    |         one_field.               |
      |         is_primary_key: true     |                                  |
      |         has_auto_increment: true |                                  |
      |     - field: owned_items         |                                  |
      |       type: alias                |                                  |
      |       meta:                      |                                  |
      |         special:                 |                                  |
      |           - o2m                  |                                  |
      | method: GET                      | code: 403                        |+
      | path: /collections/inline_owner  |                                  |

  Scenario: an empty one_field is refused on a create and on an update
    Given these requests are sent:
      | request                           | response  |
      | method: POST                      | code: 200 |+
      | path: /collections                |           |
      | payload:                          |           |
      |   collection: empty_owner         |           |
      |   schema: {}                      |           |
      |   meta: {}                        |           |
      |   fields:                         |           |
      |     - field: id                   |           |
      |       type: integer               |           |
      |       schema:                     |           |
      |         is_primary_key: true      |           |
      |         has_auto_increment: true  |           |
      | method: POST                      | code: 200 |+
      | path: /collections                |           |
      | payload:                          |           |
      |   collection: empty_item          |           |
      |   schema: {}                      |           |
      |   meta: {}                        |           |
      |   fields:                         |           |
      |     - field: id                   |           |
      |       type: integer               |           |
      |       schema:                     |           |
      |         is_primary_key: true      |           |
      |         has_auto_increment: true  |           |
      |     - field: owner                |           |
      |       type: integer               |           |
      |       schema: {}                  |           |
      |       meta: {}                    |           |
      |     - field: backup               |           |
      |       type: integer               |           |
      |       schema: {}                  |           |
      |       meta: {}                    |           |
      | method: POST                      | code: 200 |+
      | path: /relations                  |           |
      | payload:                          |           |
      |   collection: empty_item          |           |
      |   field: owner                    |           |
      |   related_collection: empty_owner |           |
      |   meta:                           |           |
      |     one_field: owned_items        |           |
    Then these requests get these responses:
      | request                           | response                           |
      | method: POST                      | code: 400                          |+
      | path: /relations                  | body:                              |
      | payload:                          |   errors:                          |
      |   collection: empty_item          |     - message: >-                  |
      |   field: backup                   |         Invalid payload.           |
      |   related_collection: empty_owner |         one_field cannot be empty. |
      |   meta:                           |                                    |
      |     one_field: ''                 |                                    |
      | method: PATCH                     | code: 400                          |+
      | path: /relations/empty_item/owner | body:                              |
      | payload:                          |   errors:                          |
      |   meta:                           |     - message: >-                  |
      |     one_field: ''                 |         Invalid payload.           |
      |                                   |         one_field cannot be empty. |

  Scenario: changing meta.one_collection on an update is refused
    Given these requests are sent:
      | request                           | response  |
      | method: POST                      | code: 200 |+
      | path: /collections                |           |
      | payload:                          |           |
      |   collection: moved_owner         |           |
      |   schema: {}                      |           |
      |   meta: {}                        |           |
      |   fields:                         |           |
      |     - field: id                   |           |
      |       type: integer               |           |
      |       schema:                     |           |
      |         is_primary_key: true      |           |
      |         has_auto_increment: true  |           |
      | method: POST                      | code: 200 |+
      | path: /collections                |           |
      | payload:                          |           |
      |   collection: moved_other         |           |
      |   schema: {}                      |           |
      |   meta: {}                        |           |
      |   fields:                         |           |
      |     - field: id                   |           |
      |       type: integer               |           |
      |       schema:                     |           |
      |         is_primary_key: true      |           |
      |         has_auto_increment: true  |           |
      | method: POST                      | code: 200 |+
      | path: /collections                |           |
      | payload:                          |           |
      |   collection: moved_item          |           |
      |   schema: {}                      |           |
      |   meta: {}                        |           |
      |   fields:                         |           |
      |     - field: id                   |           |
      |       type: integer               |           |
      |       schema:                     |           |
      |         is_primary_key: true      |           |
      |         has_auto_increment: true  |           |
      |     - field: owner                |           |
      |       type: integer               |           |
      |       schema: {}                  |           |
      |       meta: {}                    |           |
      | method: POST                      | code: 200 |+
      | path: /relations                  |           |
      | payload:                          |           |
      |   collection: moved_item          |           |
      |   field: owner                    |           |
      |   related_collection: moved_owner |           |
      |   meta:                           |           |
      |     one_field: owned_items        |           |
    Then these requests get these responses:
      | request                           | response                           |
      | method: PATCH                     | code: 400                          |+
      | path: /relations/moved_item/owner | body:                              |
      | payload:                          |   errors:                          |
      |   meta:                           |     - message: >-                  |
      |     one_collection: moved_other   |         Invalid payload.           |
      |                                   |         meta.one_collection cannot |
      |                                   |         change on an update.       |
