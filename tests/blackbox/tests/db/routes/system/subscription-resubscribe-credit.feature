Feature: A user's ending subscription credits its unused time to the next one

  - A request authenticates as the admin unless its `as` names a token.
  - The instance loads the real `@scalabus/subscriptions` bundle, and its Mollie
    and Stripe clients call fake ones.
  - The ending subscription's period runs from 2000-01-01 to 2100-01-01 and its
    invoice paid 0.10: until 2030 more than 70% of it is left, a 0.07 credit.
  - The fake Stripe answers a customer as `cus_credit_` and the subscription
    the checkout names, the fake Mollie its payment at `<mollie_page>`, being
    `https://www.mollie.com/checkout/tr_checkout_`, the row id appended.
  - The fake ECB publishes 1 EUR = 1.25 USD on the day the scenario runs, and no
    other currency; the instance stores it within a minute of boot.
  - `the CLI runs <arguments> with these variables` runs `directus <arguments>`
    against the instance's database, its env plus the variables listed.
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
    And Stripe holds this subscription:
      | column                | value            |
      | subscription          | sub_credit_<old> |
      | customer              | cus_credit_<old> |
      | directus_subscription | <old>            |
      | status                | active           |
      | cancel_at_period_end  | true             |
      | unit_amount           | 10               |
    When these requests get these responses:
      | provider | request                               | response                   |
      | mollie   | as: payer-<id>-token                  | code: 200                  |+
      |          | method: POST                          | body:                      |
      |          | path: /subscriptions/checkout/preview |   data:                    |
      |          | payload:                              |     currency: EUR          |
      |          |   plan: pro<id>                       |     lines:                 |
      |          |   provider: <provider>                |       - label: Pro         |
      |          |                                       |         amount: "0.03"     |
      |          |                                       |       - label: >-          |
      |          |                                       |           Unused time of   |
      |          |                                       |           plan Old         |
      |          |                                       |         amount: "-0.07"    |
      |          |                                       |       - label: >-          |
      |          |                                       |           2 periods paid   |
      |          |                                       |           by credit        |
      |          |                                       |         amount: "0.06"     |
      |          |                                       |     due_today: "0.02"      |
      |          |                                       |     due_today_note: >-     |
      |          |                                       |       Your credit pays 2   |
      |          |                                       |       periods, yet Mollie  |
      |          |                                       |       charges a first      |
      |          |                                       |       payment today: it    |
      |          |                                       |       sets up the payment  |
      |          |                                       |       mandate Mollie needs |
      |          |                                       |       to take the later    |
      |          |                                       |       payments.            |
      |          |                                       |     credited_at: >-        |
      |          |                                       |       <credited_at<id>>    |
      | stripe   | as: payer-<id>-token                  | code: 200                  |+
      |          | method: POST                          | body:                      |
      |          | path: /subscriptions/checkout/preview |   data:                    |
      |          | payload:                              |     currency: EUR          |
      |          |   plan: pro<id>                       |     lines:                 |
      |          |   provider: <provider>                |       - label: Pro         |
      |          |                                       |         amount: "0.03"     |
      |          |                                       |       - label: >-          |
      |          |                                       |           Unused time of   |
      |          |                                       |           plan Old         |
      |          |                                       |         amount: "-0.07"    |
      |          |                                       |       - label: >-          |
      |          |                                       |           Credit kept for  |
      |          |                                       |           later payments   |
      |          |                                       |         amount: "0.04"     |
      |          |                                       |     due_today: "0.00"      |
      |          |                                       |     credited_at: >-        |
      |          |                                       |       <credited_at<id>>    |
    And these requests get these responses:
      | request                               | response                         |
      | as: payer-<id>-token                  | code: 200                        |+
      | method: POST                          | body:                            |
      | path: /subscriptions/checkout         |   data:                          |
      | payload:                              |     subscription: <checkout>     |
      |   plan: pro<id>                       |     url: <page><checkout>        |
      |   provider: <provider>                |                                  |
      |   redirect_url: >-                    |                                  |
      |     https://shop.example.com/ok       |                                  |
      |   credited_at: <credited_at<id>>      |                                  |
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
      | request                                 | response                           |
      | method: GET                             | code: 200                          |+
      | path: /items/subscription_credits       | body:                              |
      | query:                                  |   data:                            |
      |   fields: credited_subscription,amount  |     - credited_subscription: <old> |
      |   filter[subscription][_eq]: <checkout> |       amount: "0.07"               |

    Examples:
      | provider | id  | old | page          |
      | mollie   | 191 | 193 | <mollie_page> |
      | stripe   | 192 | 194 | <stripe_page> |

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
      |                                       |       - label: >-            |
      |                                       |          Credit kept for     |
      |                                       |          later payments      |
      |                                       |         amount: "0.02"       |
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

  Scenario: the sweep deletes the old rates no event nor credit converted at
    Given the rows of directus_policies:
      | id          | name                |
      | <policy199> | Checkout credit 199 |
    And the rows of directus_users:
      | id          | email                 |
      | <payer_199> | payer-199@example.com |
    And the rows of subscription_plans:
      | id  | code   | name | policy      | amount | currency | interval     |
      | 199 | pro199 | Pro  | <policy199> | 0.03   | EUR      | {"months":1} |
    And the rows of subscription_exchange_rates:
      | id   | rate_date  | currency | rate |
      | 1991 | 2000-01-03 | EUR      | 1    |
      | 1992 | 2000-01-03 | USD      | 1.1  |
      | 1993 | 2000-01-04 | EUR      | 1    |
      | 1994 | 2000-01-04 | USD      | 1.2  |
    And this row of subscriptions:
      | column                   | value          |
      | id                       | 223            |
      | plan                     | 199            |
      | payer                    | <payer_199>    |
      | provider                 | stripe         |
      | provider_subscription_id | sub_credit_223 |
      | status                   | canceled       |
      | cancel_at_period_end     | true           |
    And this row of subscriptions:
      | column               | value       |
      | id                   | 199         |
      | plan                 | 199         |
      | payer                | <payer_199> |
      | provider             | stripe      |
      | status               | pending     |
      | cancel_at_period_end | false       |
    And the rows of subscription_credits:
      | subscription | credited_subscription | amount | exchange_rate |
      | 199          | 223                   | 0.02   | 1991          |
    When the CLI runs subscriptions sync-exchange-rates with these variables:
      | variable             | value |
      | EXTENSIONS_MUST_LOAD | true  |
    Then the CLI exited with 0, having logged:
      """
      Stored 2 exchange rates, swept 2
      """
    And these requests get these responses:
      | request                                  | response                      |
      | method: GET                              | code: 200                     |+
      | path: /items/subscription_exchange_rates | body:                         |
      | query:                                   |   data:                       |
      |   fields: id,rate_date,currency,rate     |     - id: 1991                |
      |   sort: id                               |       rate_date: "2000-01-03" |
      |   filter[rate_date][_lt]: 2001-01-01     |       currency: EUR           |
      |                                          |       rate: "1.00000000"      |
      |                                          |     - id: 1992                |
      |                                          |       rate_date: "2000-01-03" |
      |                                          |       currency: USD           |
      |                                          |       rate: "1.10000000"      |

  Scenario: a second checkout expires the open one, taking over its credit
    Given the rows of directus_policies:
      | id          | name                |
      | <policy210> | Checkout credit 210 |
    And the rows of directus_users:
      | id          | email                 | token           |
      | <payer_210> | payer-210@example.com | payer-210-token |
    And the rows of subscription_plans:
      | id  | code   | name | policy      | amount | currency | interval     |
      | 210 | pro210 | Pro  | <policy210> | 0.03   | EUR      | {"months":1} |
      | 211 | o211   | Old  | <policy210> | 0.10   | EUR      | {"months":1} |
    And this row of subscriptions:
      | column                   | value          |
      | id                       | 211            |
      | plan                     | 211            |
      | payer                    | <payer_210>    |
      | provider                 | stripe         |
      | provider_subscription_id | sub_credit_211 |
      | status                   | canceled       |
      | cancel_at_period_end     | true           |
      | current_period_start     | 2000-01-01     |
      | current_period_end       | 2100-01-01     |
    And this row of subscriptions:
      | column               | value          |
      | id                   | 212            |
      | plan                 | 210            |
      | payer                | <payer_210>    |
      | provider             | mollie         |
      | provider_customer_id | cst_credit_212 |
      | status               | pending        |
      | cancel_at_period_end | false          |
    And the rows of subscription_credits:
      | subscription | credited_subscription | amount |
      | 212          | 211                   | 0.07   |
    And this row of subscription_invoices:
      | column             | value         |
      | subscription       | 211           |
      | provider           | stripe        |
      | provider_reference | in_credit_211 |
      | status             | paid          |
      | amount             | 0.10          |
      | currency           | EUR           |
      | date_issued        | 2000-01-01    |
      | date_updated       | 2000-01-01    |
    When these requests get these responses:
      | request                         | response                         |
      | as: payer-210-token             | code: 200                        |+
      | method: POST                    | body:                            |
      | path: /subscriptions/checkout   |   data:                          |
      | payload:                        |     subscription: <checkout>     |
      |   plan: pro210                  |     url: <stripe_page><checkout> |
      |   provider: stripe              |                                  |
      |   redirect_url: >-              |                                  |
      |     https://shop.example.com/ok |                                  |
    Then these requests get these responses:
      | request                                   | response                       |
      | method: GET                               | code: 200                      |+
      | path: /items/subscriptions                | body:                          |
      | query:                                    |   data:                        |
      |   fields: id,status                       |     - id: 212                  |
      |   filter[id][_neq]: 211                   |       status: expired          |
      |   filter[payer][_eq]: <payer_210>         |     - id: <checkout>           |
      |   sort: id                                |       status: pending          |
      | method: GET                               | code: 200                      |+
      | path: /items/subscription_credits         | body:                          |
      | query:                                    |   data:                        |
      |   fields: subscription,amount             |     - subscription: <checkout> |
      |   filter[credited_subscription][_eq]: 211 |       amount: "0.07"           |

  Scenario: a Mollie payment of the checkout a later one expired is refunded in full
    Given the rows of directus_policies:
      | id          | name                |
      | <policy600> | Checkout credit 600 |
    And the rows of directus_users:
      | id          | email                 | token           |
      | <payer_600> | payer-600@example.com | payer-600-token |
    And the rows of subscription_plans:
      | id  | code   | name | policy      | amount | currency | interval     |
      | 600 | pro600 | Pro  | <policy600> | 0.03   | EUR      | {"months":1} |
      | 601 | o601   | Old  | <policy600> | 0.10   | EUR      | {"months":1} |
    And this row of subscriptions:
      | column                   | value          |
      | id                       | 601            |
      | plan                     | 601            |
      | payer                    | <payer_600>    |
      | provider                 | stripe         |
      | provider_subscription_id | sub_credit_601 |
      | status                   | canceled       |
      | cancel_at_period_end     | true           |
      | current_period_start     | 2000-01-01     |
      | current_period_end       | 2100-01-01     |
    And this row of subscriptions:
      | column               | value       |
      | id                   | 602         |
      | plan                 | 600         |
      | payer                | <payer_600> |
      | provider             | mollie      |
      | provider_customer_id | cst_old_602 |
      | status               | pending     |
      | cancel_at_period_end | false       |
    And the rows of subscription_credits:
      | subscription | credited_subscription | amount |
      | 602          | 601                   | 0.07   |
    And this row of subscription_invoices:
      | column             | value         |
      | subscription       | 601           |
      | provider           | stripe        |
      | provider_reference | in_credit_601 |
      | status             | paid          |
      | amount             | 0.10          |
      | currency           | EUR           |
      | date_issued        | 2000-01-01    |
      | date_updated       | 2000-01-01    |
    When these requests get these responses:
      | request                         | response                         |
      | as: payer-600-token             | code: 200                        |+
      | method: POST                    | body:                            |
      | path: /subscriptions/checkout   |   data:                          |
      | payload:                        |     subscription: <checkout>     |
      |   plan: pro600                  |     url: <mollie_page><checkout> |
      |   provider: mollie              |                                  |
      |   redirect_url: >-              |                                  |
      |     https://shop.example.com/ok |                                  |
    Then the providers eventually received these writes:
      | write                                      |
      | method: POST                               |+
      | path: /v2/customers                        |
      | body:                                      |
      |   email: payer-600@example.com             |
      |   metadata:                                |
      |     directus_subscription: "<checkout>"    |
      | method: POST                               |+
      | path: /v2/payments                         |
      | body:                                      |
      |   amount:                                  |
      |     currency: EUR                          |
      |     value: "0.02"                          |
      |   customerId: cst_checkout_<checkout>      |
      |   sequenceType: first                      |
      |   description: Subscription <checkout>     |
      |   redirectUrl: https://shop.example.com/ok |
      |   metadata:                                |
      |     directus_subscription: "<checkout>"    |
    When Mollie holds this first payment:
      | column                | value       |
      | payment               | tr_old_602  |
      | customer              | cst_old_602 |
      | mandate               | mdt_old_602 |
      | directus_subscription | 602         |
      | status                | paid        |
      | amount                | "0.03"      |
      | paid_at               | 2099-01-01  |
    And Mollie sends these events:
      | type         | entity     |
      | payment.paid | tr_old_602 |
    Then the providers eventually received these writes:
      | write                                  |
      | method: POST                           |+
      | path: /v2/payments/tr_old_602/refunds  |
      | body:                                  |
      |   amount:                              |
      |     currency: EUR                      |
      |     value: "0.03"                      |
    And the instance eventually logged:
      """
      Subscription sync of "mollie" "tr_old_602" refunded "0.03" "EUR": its
      subscription 602 expired before the payment
      """
    And these requests get these responses:
      | request                                   | response                       |
      | method: GET                               | code: 200                      |+
      | path: /items/subscriptions                | body:                          |
      | query:                                    |   data:                        |
      |   fields: id,status                       |     - id: 602                  |
      |   filter[id][_neq]: 601                   |       status: expired          |
      |   filter[payer][_eq]: <payer_600>         |     - id: <checkout>           |
      |   sort: id                                |       status: pending          |
      | method: GET                               | code: 200                      |+
      | path: /items/subscription_credits         | body:                          |
      | query:                                    |   data:                        |
      |   fields: subscription,amount             |     - subscription: <checkout> |
      |   filter[credited_subscription][_eq]: 601 |       amount: "0.07"           |

  Scenario: a pending subscription holding no credit leaves it to the next checkout
    Given the rows of directus_policies:
      | id          | name                |
      | <policy215> | Checkout credit 215 |
    And the rows of directus_users:
      | id          | email                 | token           |
      | <payer_215> | payer-215@example.com | payer-215-token |
    And the rows of subscription_plans:
      | id  | code   | name | policy      | amount | currency | interval     |
      | 215 | pro215 | Pro  | <policy215> | 0.03   | EUR      | {"months":1} |
      | 216 | o216   | Old  | <policy215> | 0.10   | EUR      | {"months":1} |
    And this row of subscriptions:
      | column                   | value          |
      | id                       | 216            |
      | plan                     | 216            |
      | payer                    | <payer_215>    |
      | provider                 | stripe         |
      | provider_subscription_id | sub_credit_216 |
      | status                   | canceled       |
      | cancel_at_period_end     | true           |
      | current_period_start     | 2000-01-01     |
      | current_period_end       | 2100-01-01     |
    And this row of subscriptions:
      | column               | value       |
      | id                   | 217         |
      | plan                 | 216         |
      | payer                | <payer_215> |
      | provider             | mollie      |
      | status               | pending     |
      | cancel_at_period_end | false       |
    And this row of subscription_invoices:
      | column             | value         |
      | subscription       | 216           |
      | provider           | stripe        |
      | provider_reference | in_credit_216 |
      | status             | paid          |
      | amount             | 0.10          |
      | currency           | EUR           |
      | date_issued        | 2000-01-01    |
      | date_updated       | 2000-01-01    |
    When these requests get these responses:
      | request                         | response                                |
      | as: payer-215-token             | code: 200                               |+
      | method: POST                    | body:                                   |
      | path: /subscriptions/checkout   |   data:                                 |
      | payload:                        |     subscription: <checkout>            |
      |   plan: pro215                  |     url: <stripe_page><checkout>        |
      |   provider: stripe              |                                         |
      |   redirect_url: >-              |                                         |
      |     https://shop.example.com/ok |                                         |
    Then these requests get these responses:
      | request                                 | response                         |
      | method: GET                             | code: 200                        |+
      | path: /items/subscription_credits       | body:                            |
      | query:                                  |   data:                          |
      |   fields: credited_subscription,amount  |     - credited_subscription: 216 |
      |   filter[subscription][_eq]: <checkout> |       amount: "0.07"             |

  Scenario: a resume expires the pending subscription taking its credit
    Given the rows of directus_policies:
      | id          | name                |
      | <policy220> | Checkout credit 220 |
    And the rows of directus_users:
      | id          | email                 | token           |
      | <payer_220> | payer-220@example.com | payer-220-token |
    And the rows of subscription_plans:
      | id  | code   | name | policy      | amount | currency | interval     |
      | 220 | pro220 | Pro  | <policy220> | 0.03   | EUR      | {"months":1} |
      | 221 | o221   | Old  | <policy220> | 0.10   | EUR      | {"months":1} |
    And this row of subscriptions:
      | column                   | value          |
      | id                       | 221            |
      | plan                     | 221            |
      | payer                    | <payer_220>    |
      | provider                 | stripe         |
      | provider_subscription_id | sub_credit_221 |
      | status                   | active         |
      | cancel_at_period_end     | true           |
      | current_period_start     | 2000-01-01     |
      | current_period_end       | 2100-01-01     |
    And this row of subscriptions:
      | column               | value          |
      | id                   | 222            |
      | plan                 | 220            |
      | payer                | <payer_220>    |
      | provider             | mollie         |
      | provider_customer_id | cst_credit_222 |
      | status               | pending        |
      | cancel_at_period_end | false          |
    And the rows of subscription_managers:
      | subscription | user        |
      | 221          | <payer_220> |
    And the rows of subscription_credits:
      | subscription | credited_subscription | amount |
      | 222          | 221                   | 0.07   |
    And Stripe holds this subscription:
      | column                | value          |
      | subscription          | sub_credit_221 |
      | customer              | cus_credit_221 |
      | directus_subscription | 221            |
      | status                | active         |
      | cancel_at_period_end  | true           |
    When these requests get these responses:
      | request                     | response  |
      | as: payer-220-token         | code: 204 |+
      | method: POST                |           |
      | path: /subscriptions/resume |           |
    Then the providers eventually received these writes:
      | method | path                             | body                       |
      | POST   | /v1/subscriptions/sub_credit_221 | cancel_at_period_end=false |
    And these requests get these responses:
      | request                                   | response                           |
      | method: GET                               | code: 200                          |+
      | path: /items/subscriptions                | body:                              |
      | query:                                    |   data:                            |
      |   fields: id,status,cancel_at_period_end  |     - id: 221                      |
      |   filter[payer][_eq]: <payer_220>         |       status: active               |
      |   sort: id                                |       cancel_at_period_end: false  |
      |                                           |     - id: 222                      |
      |                                           |       status: expired              |
      |                                           |       cancel_at_period_end: false  |
      | method: GET                               | code: 200                          |+
      | path: /items/subscription_credits         | body:                              |
      | query:                                    |   data: []                         |
      |   fields: subscription,amount             |                                    |
      |   filter[credited_subscription][_eq]: 221 |                                    |

  Scenario: a resume waits while the paid page taking its credit activates
    Given the rows of directus_policies:
      | id          | name                |
      | <policy243> | Checkout credit 243 |
    And the rows of directus_users:
      | id          | email                 | token           |
      | <payer_243> | payer-243@example.com | payer-243-token |
    And the rows of subscription_plans:
      | id  | code   | name | policy      | amount | currency | interval     |
      | 243 | pro243 | Pro  | <policy243> | 0.03   | EUR      | {"months":1} |
      | 244 | o244   | Old  | <policy243> | 0.10   | EUR      | {"months":1} |
    And this row of subscriptions:
      | column                   | value          |
      | id                       | 244            |
      | plan                     | 244            |
      | payer                    | <payer_243>    |
      | provider                 | stripe         |
      | provider_subscription_id | sub_credit_244 |
      | status                   | active         |
      | cancel_at_period_end     | true           |
      | current_period_start     | 2000-01-01     |
      | current_period_end       | 2100-01-01     |
    And this row of subscriptions:
      | column               | value          |
      | id                   | 245            |
      | plan                 | 243            |
      | payer                | <payer_243>    |
      | provider             | stripe         |
      | provider_customer_id | cus_credit_245 |
      | status               | pending        |
      | cancel_at_period_end | false          |
    And the rows of subscription_managers:
      | subscription | user        |
      | 244          | <payer_243> |
      | 245          | <payer_243> |
    And the rows of subscription_credits:
      | subscription | credited_subscription | amount |
      | 245          | 244                   | 0.07   |
    And Stripe holds this paid checkout session:
      | column                | value            |
      | session               | cs_checkout_245  |
      | directus_subscription | 245              |
      | subscription          | sub_checkout_245 |
      | customer              | cus_credit_245   |
    And Stripe holds this subscription:
      | column                | value            |
      | subscription          | sub_checkout_245 |
      | customer              | cus_credit_245   |
      | directus_subscription | 245              |
      | status                | active           |
    When these requests get these responses:
      | request                     | response                                |
      | as: payer-243-token         | code: 409                               |+
      | method: POST                | body:                                   |
      | path: /subscriptions/resume |   errors:                               |
      |                             |     - message: >-                       |
      |                             |         Pending subscription 245 takes  |
      |                             |         the credit of subscription 244  |
      |                             |       extensions:                       |
      |                             |         code: CREDIT_TAKEN_RESUME       |
    Then the providers received no write
    And subscription sub_checkout_245 is eventually stored:
      | status | cancel_at_period_end |
      | active | false                |
    And these requests get these responses:
      | request                                 | response                          |
      | method: GET                             | code: 200                         |+
      | path: /items/subscriptions              | body:                             |
      | query:                                  |   data:                           |
      |   fields: id,cancel_at_period_end       |     - id: 244                     |
      |   filter[payer][_eq]: <payer_243>       |       cancel_at_period_end: true  |
      |   sort: id                              |     - id: 245                     |
      |                                         |       cancel_at_period_end: false |

  Scenario: a plan seating fewer than the credited subscription is refused
    Given the rows of directus_policies:
      | id          | name                |
      | <policy213> | Checkout credit 213 |
    And the rows of directus_users:
      | id           | email                  | token           |
      | <payer_213>  | payer-213@example.com  | payer-213-token |
      | <friend_213> | friend-213@example.com |                 |
    And the rows of subscription_plans:
      | id  | code   | name | policy      | amount | currency | interval     |
      | 213 | pro213 | Pro  | <policy213> | 0.03   | EUR      | {"months":1} |
      | 214 | o214   | Old  | <policy213> | 0.10   | EUR      | {"months":1} |
    And this row of subscriptions:
      | column                   | value          |
      | id                       | 214            |
      | plan                     | 214            |
      | payer                    | <payer_213>    |
      | provider                 | stripe         |
      | provider_subscription_id | sub_credit_214 |
      | status                   | canceled       |
      | cancel_at_period_end     | true           |
      | current_period_start     | 2000-01-01     |
      | current_period_end       | 2100-01-01     |
    And the rows of subscription_beneficiaries:
      | subscription | user         |
      | 214          | <payer_213>  |
      | 214          | <friend_213> |
    And this row of subscription_invoices:
      | column             | value         |
      | subscription       | 214           |
      | provider           | stripe        |
      | provider_reference | in_credit_214 |
      | status             | paid          |
      | amount             | 0.10          |
      | currency           | EUR           |
      | date_issued        | 2000-01-01    |
      | date_updated       | 2000-01-01    |
    Then these requests get these responses:
      | request                         | response                              |
      | as: payer-213-token             | code: 400                             |+
      | method: POST                    | body:                                 |
      | path: /subscriptions/checkout   |   errors:                             |
      | payload:                        |     - message: >-                     |
      |   plan: pro213                  |         Invalid payload. Plan         |
      |   provider: stripe              |         "pro213" allows 1             |
      |   redirect_url: >-              |         beneficiaries, subscriptions  |
      |     https://shop.example.com/ok |         [214] seat 2.                 |
      |                                 |       extensions:                     |
      |                                 |         code: INVALID_PAYLOAD         |

  Scenario: a checkout echoing a preview more than 1 hour old is refused
    Given the rows of directus_policies:
      | id          | name                |
      | <policy226> | Checkout credit 226 |
    And the rows of directus_users:
      | id          | email                 | token           |
      | <payer_226> | payer-226@example.com | payer-226-token |
    And the rows of subscription_plans:
      | id  | code   | name | policy      | amount | currency | interval     |
      | 226 | pro226 | Pro  | <policy226> | 0.03   | EUR      | {"months":1} |
    Then these requests get these responses:
      | request                                 | response                       |
      | as: payer-226-token                     | code: 400                      |+
      | method: POST                            | body:                          |
      | path: /subscriptions/checkout           |   errors:                      |
      | payload:                                |     - message: >-              |
      |   plan: pro226                          |         Invalid payload.       |
      |   provider: stripe                      |         "credited_at" is more  |
      |   redirect_url: >-                      |         than 1 hour old.       |
      |     https://shop.example.com/ok         |       extensions:              |
      |   credited_at: 2000-01-01T00:00:00.000Z |         code: INVALID_PAYLOAD  |

  Scenario: an admin PATCH or DELETE of a rate or a credit row is refused
    Given the rows of directus_policies:
      | id          | name                |
      | <policy224> | Checkout credit 224 |
    And the rows of directus_users:
      | id          | email                 |
      | <payer_224> | payer-224@example.com |
    And the rows of subscription_plans:
      | id  | code   | name | policy      | amount | currency | interval     |
      | 224 | pro224 | Pro  | <policy224> | 0.03   | EUR      | {"months":1} |
    And the rows of subscription_exchange_rates:
      | id   | rate_date  | currency | rate |
      | 2241 | 2000-02-03 | USD      | 1.25 |
    And this row of subscriptions:
      | column                   | value          |
      | id                       | 225            |
      | plan                     | 224            |
      | payer                    | <payer_224>    |
      | provider                 | stripe         |
      | provider_subscription_id | sub_credit_225 |
      | status                   | canceled       |
      | cancel_at_period_end     | true           |
    And this row of subscriptions:
      | column               | value       |
      | id                   | 224         |
      | plan                 | 224         |
      | payer                | <payer_224> |
      | provider             | stripe      |
      | status               | pending     |
      | cancel_at_period_end | false       |
    And the rows of subscription_credits:
      | id   | subscription | credited_subscription | amount | exchange_rate |
      | 2241 | 224          | 225                   | 0.02   | 2241          |
    Then these requests get these responses:
      | request                                       | response                      |
      | method: PATCH                                 | code: 400                     |+
      | path: /items/subscription_exchange_rates/2241 | body:                         |
      | payload:                                      |   errors:                     |
      |   rate: 2                                     |     - message: >-             |
      |                                               |         Invalid payload. The  |
      |                                               |         exchange rates are    |
      |                                               |         read-only.            |
      |                                               |       extensions:             |
      |                                               |         code: INVALID_PAYLOAD |
      | method: PATCH                                 | code: 400                     |+
      | path: /items/subscription_credits/2241        | body:                         |
      | payload:                                      |   errors:                     |
      |   amount: 60                                  |     - message: >-             |
      |                                               |         Invalid payload. The  |
      |                                               |         credits are           |
      |                                               |         read-only.            |
      |                                               |       extensions:             |
      |                                               |         code: INVALID_PAYLOAD |
      | method: DELETE                                | code: 400                     |+
      | path: /items/subscription_exchange_rates/2241 | body:                         |
      |                                               |   errors:                     |
      |                                               |     - message: >-             |
      |                                               |         Invalid payload. The  |
      |                                               |         exchange rates are    |
      |                                               |         read-only.            |
      |                                               |       extensions:             |
      |                                               |         code: INVALID_PAYLOAD |
      | method: DELETE                                | code: 400                     |+
      | path: /items/subscription_credits/2241        | body:                         |
      |                                               |   errors:                     |
      |                                               |     - message: >-             |
      |                                               |         Invalid payload. The  |
      |                                               |         credits are           |
      |                                               |         read-only.            |
      |                                               |       extensions:             |
      |                                               |         code: INVALID_PAYLOAD |
