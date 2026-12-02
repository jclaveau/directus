Feature: An applied schema diff updates and deletes a relation

  - A request authenticates as the admin. `<run>` stands for a value unique to
    the scenario. A response cell states the keys it checks.
  - `test_wp_diff_pets.owner_id` is a many-to-one to `test_wp_diff_owners`,
    its meta deselect action left at `nullify`. `vet_id` beside it is
    another many-to-one to `test_wp_diff_owners`.
  - A diff applies only under the hash of the schema it was taken from: the
    hash is read off a forced diff against an empty snapshot, and the diff
    sent is written by hand.
  - `retry_stale_hash: <name>` re-sends the diff that remembered `<name>` and
    the row again when another file moved the schema in between, up to 3
    times.

  Scenario: a diff under a stale hash that edits a relation is refused
    Then these requests get these responses:
      | request                               | response                               |
      | method: POST                          | code: 400                              |+
      | path: /schema/apply                   | body:                                  |
      | payload:                              |   errors:                              |
      |   hash: stale-<run>                   |     - message: >-                      |
      |   diff:                               |         Invalid payload. Provided hash |
      |     collections: []                   |         does not match the current     |
      |     fields: []                        |         instance's schema hash,        |
      |     relations:                        |         indicating the schema has      |
      |       - collection: test_wp_diff_pets |         changed after this diff was    |
      |         field: owner_id               |         generated. Please generate a   |
      |         diff:                         |         new diff and try again.        |
      |           - kind: E                   |                                        |
      |             path:                     |                                        |
      |               - meta                  |                                        |
      |               - one_deselect_action   |                                        |
      |             lhs: nullify              |                                        |
      |             rhs: delete               |                                        |

  Scenario: a diff edits a relation's meta, then another deletes the relation
    Then these requests get these responses:
      | request                                     | response                          |
      | method: POST                                | code: 200                         |+
      | path: /schema/diff                          |                                   |
      | query:                                      |                                   |
      |   force: 'true'                             |                                   |
      | payload:                                    |                                   |
      |   version: 1                                |                                   |
      |   directus: '0'                             |                                   |
      |   collections: []                           |                                   |
      |   fields: []                                |                                   |
      |   relations: []                             |                                   |
      | remember:                                   |                                   |
      |   edit_hash: body.data.hash                 |                                   |
      | method: POST                                | code: 204                         |+
      | path: /schema/apply                         |                                   |
      | retry_stale_hash: edit_hash                 |                                   |
      | payload:                                    |                                   |
      |   hash: <edit_hash>                         |                                   |
      |   diff:                                     |                                   |
      |     collections: []                         |                                   |
      |     fields: []                              |                                   |
      |     relations:                              |                                   |
      |       - collection: test_wp_diff_pets       |                                   |
      |         field: owner_id                     |                                   |
      |         diff:                               |                                   |
      |           - kind: E                         |                                   |
      |             path:                           |                                   |
      |               - meta                        |                                   |
      |               - one_deselect_action         |                                   |
      |             lhs: nullify                    |                                   |
      |             rhs: delete                     |                                   |
      | method: GET                                 | code: 200                         |+
      | path: /relations/test_wp_diff_pets/owner_id | body:                             |
      |                                             |   data:                           |
      |                                             |     meta:                         |
      |                                             |       one_deselect_action: delete |
      | method: POST                                | code: 200                         |+
      | path: /schema/diff                          |                                   |
      | query:                                      |                                   |
      |   force: 'true'                             |                                   |
      | payload:                                    |                                   |
      |   version: 1                                |                                   |
      |   directus: '0'                             |                                   |
      |   collections: []                           |                                   |
      |   fields: []                                |                                   |
      |   relations: []                             |                                   |
      | remember:                                   |                                   |
      |   delete_hash: body.data.hash               |                                   |
      | method: POST                                | code: 204                         |+
      | path: /schema/apply                         |                                   |
      | retry_stale_hash: delete_hash               |                                   |
      | payload:                                    |                                   |
      |   hash: <delete_hash>                       |                                   |
      |   diff:                                     |                                   |
      |     collections: []                         |                                   |
      |     fields: []                              |                                   |
      |     relations:                              |                                   |
      |       - collection: test_wp_diff_pets       |                                   |
      |         field: owner_id                     |                                   |
      |         diff:                               |                                   |
      |           - kind: D                         |                                   |
      |             lhs:                            |                                   |
      |               collection: test_wp_diff_pets |                                   |
      |               field: owner_id               |                                   |
      | method: GET                                 | code: 403                         |+
      | path: /relations/test_wp_diff_pets/owner_id | body:                             |
      |                                             |   errors:                         |
      |                                             |     - message: "No result         |
      |                                             |         found for relation        |
      |                                             |         test_wp_diff_\\           |
      |                                             |         pets.owner_id during      |
      |                                             |         items.readOne()"          |

  Scenario: a diff whose first entry drops a meta key edits the relation
    Then these requests get these responses:
      | request                                   | response                          |
      | method: POST                              | code: 200                         |+
      | path: /schema/diff                        |                                   |
      | query:                                    |                                   |
      |   force: 'true'                           |                                   |
      | payload:                                  |                                   |
      |   version: 1                              |                                   |
      |   directus: '0'                           |                                   |
      |   collections: []                         |                                   |
      |   fields: []                              |                                   |
      |   relations: []                           |                                   |
      | remember:                                 |                                   |
      |   vet_hash: body.data.hash                |                                   |
      | method: POST                              | code: 204                         |+
      | path: /schema/apply                       |                                   |
      | retry_stale_hash: vet_hash                |                                   |
      | payload:                                  |                                   |
      |   hash: <vet_hash>                        |                                   |
      |   diff:                                   |                                   |
      |     collections: []                       |                                   |
      |     fields: []                            |                                   |
      |     relations:                            |                                   |
      |       - collection: test_wp_diff_pets     |                                   |
      |         field: vet_id                     |                                   |
      |         diff:                             |                                   |
      |           - kind: D                       |                                   |
      |             path:                         |                                   |
      |               - meta                      |                                   |
      |               - sort_field                |                                   |
      |             lhs: null                     |                                   |
      |           - kind: E                       |                                   |
      |             path:                         |                                   |
      |               - meta                      |                                   |
      |               - one_deselect_action       |                                   |
      |             lhs: nullify                  |                                   |
      |             rhs: delete                   |                                   |
      | method: GET                               | code: 200                         |+
      | path: /relations/test_wp_diff_pets/vet_id | body:                             |
      |                                           |   data:                           |
      |                                           |     schema:                       |
      |                                           |       foreign_key_table: >-       |
      |                                           |         test_wp_diff_owners       |
      |                                           |     meta:                         |
      |                                           |       one_deselect_action: delete |

  Scenario: a diff turns aliases into o2m ones the relations it adds name
    Given these requests are sent:
      | request                           | response  |
      | method: POST                      | code: 200 |+
      | path: /collections                |           |
      | payload:                          |           |
      |   collection: diff_alias_owner    |           |
      |   schema: {}                      |           |
      |   meta: {}                        |           |
      |   fields:                         |           |
      |     - field: id                   |           |
      |       type: integer               |           |
      |       schema:                     |           |
      |         is_primary_key: true      |           |
      |         has_auto_increment: true  |           |
      |     - field: items                |           |
      |       type: alias                 |           |
      |       meta:                       |           |
      |         special:                  |           |
      |           - alias                 |           |
      |           - no-data               |           |
      | method: POST                      | code: 200 |+
      | path: /collections                |           |
      | payload:                          |           |
      |   collection: diff_alias_item     |           |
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
      |     - field: extra_owner          |           |
      |       type: integer               |           |
      |       schema: {}                  |           |
      |       meta: {}                    |           |
    Then these requests get these responses:
      | request                                        | response                     |
      | method: POST                                   | code: 200                    |+
      | path: /schema/diff                             |                              |
      | query:                                         |                              |
      |   force: 'true'                                |                              |
      | payload:                                       |                              |
      |   version: 1                                   |                              |
      |   directus: '0'                                |                              |
      |   collections: []                              |                              |
      |   fields: []                                   |                              |
      |   relations: []                                |                              |
      | remember:                                      |                              |
      |   alias_hash: body.data.hash                   |                              |
      | method: POST                                   | code: 204                    |+
      | path: /schema/apply                            |                              |
      | retry_stale_hash: alias_hash                   |                              |
      | payload:                                       |                              |
      |   hash: <alias_hash>                           |                              |
      |   diff:                                        |                              |
      |     collections:                               |                              |
      |       - collection: diff_alias_new_owner       |                              |
      |         diff:                                  |                              |
      |           - kind: N                            |                              |
      |             rhs:                               |                              |
      |               collection: diff_alias_new_owner |                              |
      |               meta: {}                         |                              |
      |               schema:                          |                              |
      |                 name: diff_alias_new_owner     |                              |
      |     fields:                                    |                              |
      |       - collection: diff_alias_new_owner       |                              |
      |         field: id                              |                              |
      |         diff:                                  |                              |
      |           - kind: N                            |                              |
      |             rhs:                               |                              |
      |               collection: diff_alias_new_owner |                              |
      |               field: id                        |                              |
      |               type: integer                    |                              |
      |               meta: null                       |                              |
      |               schema:                          |                              |
      |                 is_primary_key: true           |                              |
      |                 has_auto_increment: true       |                              |
      |       - collection: diff_alias_new_owner       |                              |
      |         field: items                           |                              |
      |         diff:                                  |                              |
      |           - kind: N                            |                              |
      |             rhs:                               |                              |
      |               collection: diff_alias_new_owner |                              |
      |               field: items                     |                              |
      |               type: alias                      |                              |
      |               meta:                            |                              |
      |                 special:                       |                              |
      |                   - o2m                        |                              |
      |               schema: null                     |                              |
      |       - collection: diff_alias_owner           |                              |
      |         field: items                           |                              |
      |         diff:                                  |                              |
      |           - kind: E                            |                              |
      |             path:                              |                              |
      |               - meta                           |                              |
      |               - special                        |                              |
      |             lhs:                               |                              |
      |               - alias                          |                              |
      |               - no-data                        |                              |
      |             rhs:                               |                              |
      |               - o2m                            |                              |
      |       - collection: diff_alias_owner           |                              |
      |         field: extra_items                     |                              |
      |         diff:                                  |                              |
      |           - kind: N                            |                              |
      |             rhs:                               |                              |
      |               collection: diff_alias_owner     |                              |
      |               field: extra_items               |                              |
      |               type: alias                      |                              |
      |               meta:                            |                              |
      |                 special:                       |                              |
      |                   - o2m                        |                              |
      |               schema: null                     |                              |
      |       - collection: diff_alias_item            |                              |
      |         field: new_owner                       |                              |
      |         diff:                                  |                              |
      |           - kind: N                            |                              |
      |             rhs:                               |                              |
      |               collection: diff_alias_item      |                              |
      |               field: new_owner                 |                              |
      |               type: integer                    |                              |
      |               meta: {}                         |                              |
      |               schema: {}                       |                              |
      |     relations:                                 |                              |
      |       - collection: diff_alias_item            |                              |
      |         field: owner                           |                              |
      |         related_collection: diff_alias_owner   |                              |
      |         diff:                                  |                              |
      |           - kind: N                            |                              |
      |             rhs:                               |                              |
      |               related_collection: >-           |                              |
      |                 diff_alias_owner               |                              |
      |               meta:                            |                              |
      |                 one_field: items               |                              |
      |               schema:                          |                              |
      |                 on_delete: SET NULL            |                              |
      |       - collection: diff_alias_item            |                              |
      |         field: extra_owner                     |                              |
      |         related_collection: diff_alias_owner   |                              |
      |         diff:                                  |                              |
      |           - kind: N                            |                              |
      |             rhs:                               |                              |
      |               related_collection: >-           |                              |
      |                 diff_alias_owner               |                              |
      |               meta:                            |                              |
      |                 one_field: extra_items         |                              |
      |               schema:                          |                              |
      |                 on_delete: SET NULL            |                              |
      |       - collection: diff_alias_item            |                              |
      |         field: new_owner                       |                              |
      |         related_collection: >-                 |                              |
      |           diff_alias_new_owner                 |                              |
      |         diff:                                  |                              |
      |           - kind: N                            |                              |
      |             rhs:                               |                              |
      |               related_collection: >-           |                              |
      |                 diff_alias_new_owner           |                              |
      |               meta:                            |                              |
      |                 one_field: items               |                              |
      |               schema:                          |                              |
      |                 on_delete: SET NULL            |                              |
      | method: GET                                    | code: 200                    |+
      | path: /fields/diff_alias_owner/items           | body:                        |
      |                                                |   data:                      |
      |                                                |     meta:                    |
      |                                                |       special:               |
      |                                                |         - o2m                |
      | method: GET                                    | code: 200                    |+
      | path: /relations/diff_alias_item/owner         | body:                        |
      |                                                |   data:                      |
      |                                                |     meta:                    |
      |                                                |       one_field: items       |
      | method: GET                                    | code: 200                    |+
      | path: /relations/diff_alias_item/extra_owner   | body:                        |
      |                                                |   data:                      |
      |                                                |     meta:                    |
      |                                                |       one_field: extra_items |
      | method: GET                                    | code: 200                    |+
      | path: /relations/diff_alias_item/new_owner     | body:                        |
      |                                                |   data:                      |
      |                                                |     meta:                    |
      |                                                |       one_field: items       |
      | method: GET                                    | code: 200                    |+
      | path: /items/diff_alias_new_owner              |                              |
      | query:                                         |                              |
      |   fields: items                                |                              |
      | method: DELETE                                 | code: 204                    |+
      | path: /collections/diff_alias_item             |                              |
      | method: DELETE                                 | code: 204                    |+
      | path: /collections/diff_alias_owner            |                              |
      | method: DELETE                                 | code: 204                    |+
      | path: /collections/diff_alias_new_owner        |                              |

  Scenario: a diff creating a collection whose o2m alias no relation names is refused
    Then these requests get these responses:
      | request                                        | response                     |
      | method: POST                                   | code: 200                    |+
      | path: /schema/diff                             |                              |
      | query:                                         |                              |
      |   force: 'true'                                |                              |
      | payload:                                       |                              |
      |   version: 1                                   |                              |
      |   directus: '0'                                |                              |
      |   collections: []                              |                              |
      |   fields: []                                   |                              |
      |   relations: []                                |                              |
      | remember:                                      |                              |
      |   unnamed_hash: body.data.hash                 |                              |
      | method: POST                                   | code: 400                    |+
      | path: /schema/apply                            | body:                        |
      | retry_stale_hash: unnamed_hash                 |   errors:                    |
      | payload:                                       |     - message: >-            |
      |   hash: <unnamed_hash>                         |         Invalid payload.     |
      |   diff:                                        |         Field "items" of     |
      |     collections:                               |         "diff_unnamed_owner" |
      |       - collection: diff_unnamed_owner         |         is a relational      |
      |         diff:                                  |         alias no relation    |
      |           - kind: N                            |         names in one_field.  |
      |             rhs:                               |                              |
      |               collection: diff_unnamed_owner   |                              |
      |               meta: {}                         |                              |
      |               schema:                          |                              |
      |                 name: diff_unnamed_owner       |                              |
      |     fields:                                    |                              |
      |       - collection: diff_unnamed_owner         |                              |
      |         field: id                              |                              |
      |         diff:                                  |                              |
      |           - kind: N                            |                              |
      |             rhs:                               |                              |
      |               collection: diff_unnamed_owner   |                              |
      |               field: id                        |                              |
      |               type: integer                    |                              |
      |               meta: null                       |                              |
      |               schema:                          |                              |
      |                 is_primary_key: true           |                              |
      |                 has_auto_increment: true       |                              |
      |       - collection: diff_unnamed_owner         |                              |
      |         field: items                           |                              |
      |         diff:                                  |                              |
      |           - kind: N                            |                              |
      |             rhs:                               |                              |
      |               collection: diff_unnamed_owner   |                              |
      |               field: items                     |                              |
      |               type: alias                      |                              |
      |               meta:                            |                              |
      |                 special:                       |                              |
      |                   - o2m                        |                              |
      |               schema: null                     |                              |
      |     relations: []                              |                              |
      | method: GET                                    | code: 403                    |+
      | path: /collections/diff_unnamed_owner          |                              |
