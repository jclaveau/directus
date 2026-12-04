Feature: A user's ending subscription credits its unused time to the next one

  - A request authenticates as the admin unless its `as` names a token.
  - The instance loads the real `@scalabus/subscriptions` bundle, and its Mollie
    and Stripe clients call fake ones.
  - The ending subscription's period runs from 2000-01-01 to 2100-01-01 and its
    invoice paid 0.10: until 2030 more than 70% of it is left, a 0.07 credit.
  - The fake Stripe answers a customer as `cus_credit_` and the subscription
    the checkout names, the fake Mollie its payment at `<mollie_page>`, being
    `https://www.mollie.com/checkout/tr_checkout_`, the row id appended.
  - The fake ECB publishes 1 EUR = 1.25 USD on 2026-12-04, and no other
    currency.
  - A `<name>` stands for one value, the same in the tables and the requests; a
    `<name>` first met in a response takes the value found there.
  - A `Scenario Outline` runs once per provider of its `Examples`; a table with a
    `provider` column keeps that provider's rows.

  Scenario Outline: a <provider> user sees their unused time come off, then pays
    Given the rows of directus_policies:
      | id           | name                 |
      | <policy<id>> | Checkout credit <id> |
    And the rows of directus_users:
      | id           | email                  | token            |
      | <payer_<id>> | payer-<id>@example.com | payer-<id>-token |
    And the rows of subscription_plans:
      | id    | code    | name | policy       | amount | currency | interval     |
      | <old> | o<id>   | Old  | <policy<id>> | 0.10   | EUR      | {"months":1} |
      | <id>  | pro<id> | Pro  | <policy<id>> | 0.03   | EUR      | {"months":1} |
    And this row of subscriptions:
      | column                   | value            |
      | id                       | <old>            |
      | plan                     | <old>            |
      | payer                    | <payer_<id>>     |
      | provider                 | stripe           |
      | provider_subscription_id | sub_credit_<old> |
      | status                   | active           |
      | cancel_at_period_end     | true             |
      | current_period_start     | 2000-01-01       |
      | current_period_end       | 2100-01-01       |
    And this row of subscription_invoices:
      | column             | value           |
      | subscription       | <old>           |
      | provider           | stripe          |
      | provider_reference | in_credit_<old> |
      | status             | paid            |
      | amount             | 0.10            |
      | currency           | EUR             |
      | date_issued        | 2000-01-01      |
      | date_updated       | 2000-01-01      |
    When these requests get these responses:
      | request                               | response                         |
      | as: payer-<id>-token                  | code: 200                        |+
      | method: POST                          | body:                            |
      | path: /subscriptions/checkout/preview |   data:                          |
      | payload:                              |     currency: EUR                |
      |   plan: pro<id>                       |     lines:                       |
      |   provider: <provider>                |       - label: Pro               |
      |                                       |         amount: "0.03"           |
      |                                       |       - label: >-                |
      |                                       |          Unused time of plan Old |
      |                                       |         amount: "-0.07"          |
      |                                       |     due_today: "<due>"           |
      | as: payer-<id>-token                  | code: 200                        |+
      | method: POST                          | body:                            |
      | path: /subscriptions/checkout         |   data:                          |
      | payload:                              |     subscription: <checkout>     |
      |   plan: pro<id>                       |     url: <page><checkout>        |
      |   provider: <provider>                |                                  |
      |   redirect_url: >-                    |                                  |
      |     https://shop.example.com/ok       |                                  |
    Then the providers eventually received these writes:
      | provider | write                                      |
      | stripe   | method: POST                               |+
      |          | path: /v1/customers                        |
      |          | body:                                      |
      |          |   email: payer-<id>@example.com            |
      |          |   balance: -7                              |
      |          |   metadata:                                |
      |          |     directus_subscription: <checkout>      |
      | stripe   | method: POST                               |+
      |          | path: /v1/checkout/sessions                |
      |          | body:                                      |
      |          |   mode: subscription                       |
      |          |   customer: cus_credit_<checkout>          |
      |          |   line_items:                              |
      |          |     - quantity: 1                          |
      |          |       price_data:                          |
      |          |         currency: eur                      |
      |          |         unit_amount: 3                     |
      |          |         recurring:                         |
      |          |           interval: month                  |
      |          |           interval_count: 1                |
      |          |         product_data:                      |
      |          |           name: Pro                        |
      |          |   subscription_data:                       |
      |          |     metadata:                              |
      |          |       directus_subscription: <checkout>    |
      |          |   metadata:                                |
      |          |     directus_subscription: <checkout>      |
      |          |   success_url: https://shop.example.com/ok |
      |          |   cancel_url: https://shop.example.com/ok  |
      | mollie   | method: POST                               |+
      |          | path: /v2/customers                        |
      |          | body:                                      |
      |          |   email: payer-<id>@example.com            |
      |          |   metadata:                                |
      |          |     directus_subscription: "<checkout>"    |
      | mollie   | method: POST                               |+
      |          | path: /v2/payments                         |
      |          | body:                                      |
      |          |   amount:                                  |
      |          |     currency: EUR                          |
      |          |     value: "0.02"                          |
      |          |   customerId: cst_checkout_<checkout>      |
      |          |   sequenceType: first                      |
      |          |   description: Subscription <checkout>     |
      |          |   redirectUrl: https://shop.example.com/ok |
      |          |   metadata:                                |
      |          |     directus_subscription: "<checkout>"    |
    And these requests get these responses:
      | request                               | response                    |
      | method: GET                           | code: 200                   |+
      | path: /items/subscriptions/<checkout> | body:                       |
      | query:                                |   data:                     |
      |   fields: status,checkout_credit      |     status: pending         |
      |                                       |     checkout_credit: "0.07" |

    Examples:
      | provider | id  | old | due  | page          |
      | mollie   | 191 | 193 | 0.02 | <mollie_page> |
      | stripe   | 192 | 194 | 0.00 | <stripe_page> |

  Scenario: a credit in another currency comes off at the ECB's rate
    Given the rows of directus_policies:
      | id          | name                |
      | <policy195> | Checkout credit 195 |
    And the rows of directus_users:
      | id          | email                 | token           |
      | <payer_195> | payer-195@example.com | payer-195-token |
    And the rows of subscription_plans:
      | id  | code   | name | policy      | amount | currency | interval     |
      | 195 | pro195 | Pro  | <policy195> | 0.03   | EUR      | {"months":1} |
      | 196 | o196   | Old  | <policy195> | 0.10   | USD      | {"months":1} |
    And this row of subscriptions:
      | column                   | value          |
      | id                       | 196            |
      | plan                     | 196            |
      | payer                    | <payer_195>    |
      | provider                 | stripe         |
      | provider_subscription_id | sub_credit_196 |
      | status                   | canceled       |
      | cancel_at_period_end     | true           |
      | current_period_start     | 2000-01-01     |
      | current_period_end       | 2100-01-01     |
    And this row of subscription_invoices:
      | column             | value         |
      | subscription       | 196           |
      | provider           | stripe        |
      | provider_reference | in_credit_196 |
      | status             | paid          |
      | amount             | 0.10          |
      | currency           | USD           |
      | date_issued        | 2000-01-01    |
      | date_updated       | 2000-01-01    |
    Then these requests get these responses:
      | request                               | response                     |
      | as: payer-195-token                   | code: 200                    |+
      | method: POST                          | body:                        |
      | path: /subscriptions/checkout/preview |   data:                      |
      | payload:                              |     currency: EUR            |
      |   plan: pro195                        |     lines:                   |
      |   provider: stripe                    |       - label: Pro           |
      |                                       |         amount: "0.03"       |
      |                                       |       - label: >-            |
      |                                       |          Unused time of plan |
      |                                       |          Old (0.07 USD at    |
      |                                       |          0.8000)             |
      |                                       |         amount: "-0.05"      |
      |                                       |     due_today: "0.00"        |

  Scenario: a credit in a currency the ECB does not list is not credited
    Given the rows of directus_policies:
      | id          | name                |
      | <policy197> | Checkout credit 197 |
    And the rows of directus_users:
      | id          | email                 | token           |
      | <payer_197> | payer-197@example.com | payer-197-token |
    And the rows of subscription_plans:
      | id  | code   | name | policy      | amount | currency | interval     |
      | 197 | pro197 | Pro  | <policy197> | 0.03   | EUR      | {"months":1} |
      | 198 | o198   | Old  | <policy197> | 0.10   | XTS      | {"months":1} |
    And this row of subscriptions:
      | column                   | value          |
      | id                       | 198            |
      | plan                     | 198            |
      | payer                    | <payer_197>    |
      | provider                 | stripe         |
      | provider_subscription_id | sub_credit_198 |
      | status                   | canceled       |
      | cancel_at_period_end     | true           |
      | current_period_start     | 2000-01-01     |
      | current_period_end       | 2100-01-01     |
    And this row of subscription_invoices:
      | column             | value         |
      | subscription       | 198           |
      | provider           | stripe        |
      | provider_reference | in_credit_198 |
      | status             | paid          |
      | amount             | 0.10          |
      | currency           | XTS           |
      | date_issued        | 2000-01-01    |
      | date_updated       | 2000-01-01    |
    Then these requests get these responses:
      | request                               | response                       |
      | as: payer-197-token                   | code: 200                      |+
      | method: POST                          | body:                          |
      | path: /subscriptions/checkout/preview |   data:                        |
      | payload:                              |     currency: EUR              |
      |   plan: pro197                        |     lines:                     |
      |   provider: stripe                    |       - label: Pro             |
      |                                       |         amount: "0.03"         |
      |                                       |       - label: >-              |
      |                                       |          Unused time of plan   |
      |                                       |          Old not credited: The |
      |                                       |          ECB lists no rate for |
      |                                       |          "XTS"                 |
      |                                       |         amount: "0.00"         |
      |                                       |     due_today: "0.03"          |
