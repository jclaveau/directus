Feature: A payer runs one subscription of each group, and one of each plan in no group

  - A request authenticates as the admin unless its `as` names a token.
  - A `subscriptions` row takes its plan's group as `exclusive_group_copy`.
  - A `<name>` stands for one value, the same in the tables and the requests.

  Scenario: a second checkout of a plan in no group is refused, naming the plan
    Given the rows of directus_policies:
      | id       | name         |
      | <pol381> | Checkout 381 |
    And the rows of directus_users:
      | id          | email                 | token           |
      | <payer_381> | payer-381@example.com | payer-381-token |
    And the rows of subscription_plans:
      | id  | code   | name | policy   | amount | currency | interval     | status |
      | 381 | pro381 | Pro  | <pol381> | 0.10   | EUR      | {"months":1} | active |
    And the rows of subscriptions:
      | id  | plan | payer       | provider | status |
      | 382 | 381  | <payer_381> | stripe   | active |
    Then these requests get these responses:
      | request                         | response                              |
      | as: payer-381-token             | code: 400                             |+
      | method: POST                    | body:                                 |
      | path: /subscriptions/checkout   |   errors:                             |
      | payload:                        |     - message: >-                     |
      |   plan: pro381                  |         Invalid payload. Subscription |
      |   provider: stripe              |         382 of the payer already runs |
      |   redirect_url: >-              |         plan "pro381".                |
      |     https://shop.example.com/ok |       extensions:                     |
      |                                 |         code: INVALID_PAYLOAD         |

  Scenario: a checkout of a plan in a group the payer runs is refused, naming it
    Given the rows of directus_policies:
      | id       | name         |
      | <pol386> | Checkout 386 |
    And the rows of directus_users:
      | id          | email                 | token           |
      | <payer_386> | payer-386@example.com | payer-386-token |
    And the rows of subscription_exclusive_groups:
      | id  | name    |
      | 386 | Team386 |
    And the rows of subscription_plans:
      | id  | code | name | policy   | amount | currency | interval    | exclusive_group |
      | 386 | p386 | Pro  | <pol386> | 0.10   | EUR      | {"years":1} | 386             |
      | 387 | m387 | Max  | <pol386> | 0.20   | EUR      | {"years":1} | 386             |
    And the rows of subscriptions:
      | id  | plan | payer       | provider | status |
      | 388 | 386  | <payer_386> | stripe   | active |
    Then these requests get these responses:
      | request                         | response                              |
      | as: payer-386-token             | code: 400                             |+
      | method: POST                    | body:                                 |
      | path: /subscriptions/checkout   |   errors:                             |
      | payload:                        |     - message: >-                     |
      |   plan: m387                    |         Invalid payload. Subscription |
      |   provider: stripe              |         388 of the payer already runs |
      |   redirect_url: >-              |         in exclusive group "Team386". |
      |     https://shop.example.com/ok |       extensions:                     |
      |                                 |         code: INVALID_PAYLOAD         |

  Scenario: a plan naming no stored group is refused
    Given the rows of directus_policies:
      | id       | name         |
      | <pol391> | Checkout 391 |
    And the rows of subscription_exclusive_groups:
      | id  | name    |
      | 391 | Team391 |
    Then these requests get these responses:
      | request                         | response                                  |
      | method: POST                    | code: 400                                 |+
      | path: /items/subscription_plans | body:                                     |
      | payload:                        |   errors:                                 |
      |   id: 392                       |     - message: >-                         |
      |   code: max392                  |         Invalid foreign key "392" for     |
      |   name: Max                     |         field "exclusive_group" in        |
      |   policy: <pol391>              |         collection "subscription_plans"   |
      |   amount: "0.20"                |         (references                       |
      |   currency: EUR                 |         "subscription_exclusive_groups"). |
      |   interval:                     |       extensions:                         |
      |     months: 1                   |         code: INVALID_FOREIGN_KEY         |
      |   exclusive_group: 392          |                                           |

  Scenario: the database refuses a 2nd running row in a group, from any writer
    Given the rows of directus_policies:
      | id       | name         |
      | <pol401> | Checkout 401 |
    And the rows of directus_users:
      | id          | email                 | token           |
      | <payer_401> | payer-401@example.com | payer-401-token |
    And the rows of subscription_exclusive_groups:
      | id  | name      |
      | 401 | Team401   |
      | 402 | Gamers402 |
    And the rows of subscription_plans:
      | id  | code | name | policy   | amount | currency | interval    | exclusive_group |
      | 401 | p401 | Pro  | <pol401> | 0.10   | EUR      | {"years":1} | 401             |
      | 402 | m402 | Max  | <pol401> | 0.20   | EUR      | {"years":1} | 401             |
      | 404 | g404 | Game | <pol401> | 0.05   | EUR      | {"years":1} | 402             |
      | 406 | s406 | Solo | <pol401> | 0.05   | EUR      | {"years":1} | null            |
    And the rows of subscriptions:
      | id  | plan | payer       | provider | status |
      | 403 | 401  | <payer_401> | stripe   | active |
      | 405 | 404  | <payer_401> | stripe   | active |
      | 407 | 406  | <payer_401> | stripe   | active |
    Then these requests get these responses:
      | request                              | response                           |
      | method: POST                         | code: 400                          |+
      | path: /items/subscriptions           | body:                              |
      | payload:                             |   errors:                          |
      |   id: 408                            |     - message: >-                  |
      |   plan: 402                          |         Value for field "payer,    |
      |   payer: <payer_401>                 |         exclusive_group_copy" in   |
      |   provider: stripe                   |         collection "subscriptions" |
      |   status: active                     |         has to be unique.          |
      |   date_created: 2026-10-01T00:00:00Z |       extensions:                  |
      |   date_updated: 2026-10-01T00:00:00Z |         code: RECORD_NOT_UNIQUE    |
      | method: PATCH                        | code: 400                          |+
      | path: /items/subscription_plans/404  | body:                              |
      | payload:                             |   errors:                          |
      |   exclusive_group: 401               |     - message: >-                  |
      |                                      |         Value for field "payer,    |
      |                                      |         exclusive_group_copy" in   |
      |                                      |         collection "subscriptions" |
      |                                      |         has to be unique.          |
      |                                      |       extensions:                  |
      |                                      |         code: RECORD_NOT_UNIQUE    |
      | method: PATCH                        | code: 400                          |+
      | path: /items/subscription_plans/406  | body:                              |
      | payload:                             |   errors:                          |
      |   exclusive_group: 401               |     - message: >-                  |
      |                                      |         Value for field "payer,    |
      |                                      |         exclusive_group_copy" in   |
      |                                      |         collection "subscriptions" |
      |                                      |         has to be unique.          |
      |                                      |       extensions:                  |
      |                                      |         code: RECORD_NOT_UNIQUE    |
    And these requests get these responses:
      | request                           | response                         |
      | method: GET                       | code: 200                        |+
      | path: /items/subscriptions        | body:                            |
      | query:                            |   data:                          |
      |   fields: id,exclusive_group_copy |     - id: 403                    |
      |   filter[payer][_eq]: <payer_401> |       exclusive_group_copy: 401  |
      |   sort: id                        |     - id: 405                    |
      |                                   |       exclusive_group_copy: 402  |
      |                                   |     - id: 407                    |
      |                                   |       exclusive_group_copy: null |
