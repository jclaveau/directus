Feature: A subscription's seats, its Stripe cancels and its plan changes

  - A request authenticates as the admin unless its `as` names a token;
    `as: public` sends none, like a provider.
  - The instance loads the real `@scalabus/subscriptions` bundle, and its Mollie
    and Stripe clients call fake ones, answering what `holds` says.
  - `these pending subscriptions, each with its own plan` writes, for an `id` of
    21: the policy `<policy_21>` named `Lifecycle 21`, the plan 21 `plan-21`
    selling 10 EUR a month, and the subscription 21 pending at `provider`, which
    the user `<user_{manager}>` manages and benefits from. A `manager` equal to
    the `id` also writes that user, with the email `lifecycle-21@example.com` and
    the token `lifecycle-21-token`.
  - A provider names the pending subscription it bills in its metadata
    `directus_subscription`, as the checkout wrote it, which a holding names
    too.
  - The instance's `SUBSCRIPTIONS_MOLLIE_WEBHOOK_SECRETS` lists
    `mollie_secret_blackbox`, then `mollie_secret_old`.
  - `Mollie sends these events` posts one next-gen event per row, signed with
    `mollie_secret_blackbox`; `entity` is its `entityId`. `these Mollie events
    get these responses` signs each event with the `secret` its cell names.
  - A `<name>` stands for one uuid, the same in the tables and the requests.
  - `received these writes` reads what the providers received since it last read.
    A `write` cell is the YAML of one write; a write without `body` has none.
  - The instance also loads `subscriptions-synced-listener`, a hook logging
    `subscriptions.synced` and one `field=<value as JSON>` per payload field
    for each such action it receives.
  - `the CLI runs <arguments> with these variables` runs `directus <arguments>`
    against the instance's database, its env plus the variables listed.

  Scenario: a paid webhook on a locked plan still grants it
    Given these pending subscriptions, each with its own plan:
      | id | provider | manager | beneficiaries_max | plan_status          |
      | 83 | mollie   | 83      | 1                 | subscriptions-locked |
    And Mollie holds this subscription:
      | column                | value      |
      | payment               | tr_locked  |
      | customer              | cst_locked |
      | subscription          | sub_locked |
      | directus_subscription | 83         |
      | status                | active     |
    When Mollie sends these events:
      | type         | entity    |
      | payment.paid | tr_locked |
    Then this access is eventually stored:
      | user      | policy      | managed_by              |
      | <user_83> | <policy_83> | @scalabus/subscriptions |

  Scenario: a plan changed in the provider's portal keeps the plan sold, logged
    Given these pending subscriptions, each with its own plan:
      | id | provider | manager | beneficiaries_max | plan_status |
      | 85 | mollie   | 85      | 1                 | active      |
    And Mollie holds this subscription:
      | column                | value      |
      | payment               | tr_billed  |
      | customer              | cst_billed |
      | subscription          | sub_billed |
      | directus_subscription | 85         |
      | status                | active     |
      | amount                | "20.00"    |
    When Mollie sends these events:
      | type         | entity    |
      | payment.paid | tr_billed |
    Then this access is eventually stored:
      | user      | policy      | managed_by              |
      | <user_85> | <policy_85> | @scalabus/subscriptions |
    And the instance eventually logged:
      """
      Subscription 85 is billed
      {"amountCents":2000,"currency":"EUR","interval":{"months":1,"days":0}} by
      "mollie", its plan "plan-85" sold it at
      {"amountCents":1000,"currency":"EUR","interval":{"months":1,"days":0}}
      """

  Scenario: a plan changed in the Stripe portal keeps the plan sold, logged
    Given these pending subscriptions, each with its own plan:
      | id | provider | manager | beneficiaries_max | plan_status |
      | 94 | stripe   | 94      | 1                 | active      |
    And Stripe holds this subscription:
      | column                | value        |
      | subscription          | sub_repriced |
      | customer              | cus_repriced |
      | directus_subscription | 94           |
      | status                | active       |
      | unit_amount           | 2000         |
    When Stripe sends these events:
      | type                          | subscription |
      | customer.subscription.updated | sub_repriced |
    Then this access is eventually stored:
      | user      | policy      | managed_by              |
      | <user_94> | <policy_94> | @scalabus/subscriptions |
    And the instance eventually logged:
      """
      Subscription 94 is billed
      {"amountCents":2000,"currency":"EUR","interval":{"months":1,"days":0}} by
      "stripe", its plan "plan-94" sold it at
      {"amountCents":1000,"currency":"EUR","interval":{"months":1,"days":0}}
      """

  Scenario: a manager seats beneficiaries up to the plan's maximum, freed by a delete
    Given these pending subscriptions, each with its own plan:
      | id | provider | manager | beneficiaries_max | plan_status |
      | 86 | mollie   | 86      | 2                 | active      |
    And the rows of directus_users:
      | id          | email                           | token                     |
      | <friend_86> | lifecycle-friend-86@example.com | lifecycle-friend-86-token |
      | <other_86>  | lifecycle-other-86@example.com  | lifecycle-other-86-token  |
    And Mollie holds this subscription:
      | column                | value     |
      | payment               | tr_seats  |
      | customer              | cst_seats |
      | subscription          | sub_seats |
      | directus_subscription | 86        |
      | status                | active    |
    When Mollie sends these events:
      | type         | entity   |
      | payment.paid | tr_seats |
    Then this access is eventually stored:
      | user      | policy      | managed_by              |
      | <user_86> | <policy_86> | @scalabus/subscriptions |
    And these requests get these responses:
      | request                            | response                                  |
      | as: lifecycle-other-86-token       | code: 403                                 |+
      | method: POST                       | body:                                     |
      | path: /subscriptions/beneficiaries |   errors:                                 |
      | payload:                           |     - message: >-                         |
      |   subscription: 86                 |         You don't have permission to      |
      |   user: <other_86>                 |         access this.                      |
      |                                    |       extensions:                         |
      |                                    |         code: FORBIDDEN                   |
      | as: lifecycle-86-token             | code: 200                                 |+
      | method: POST                       |                                           |
      | path: /subscriptions/beneficiaries |                                           |
      | payload:                           |                                           |
      |   subscription: 86                 |                                           |
      |   user: <friend_86>                |                                           |
      | as: lifecycle-86-token             | code: 400                                 |+
      | method: POST                       | body:                                     |
      | path: /subscriptions/beneficiaries |   errors:                                 |
      | payload:                           |     - message: >-                         |
      |   subscription: 86                 |         Invalid payload. User             |
      |   user: <friend_86>                |         "<friend_86>" already             |
      |                                    |         benefits from subscription 86.    |
      |                                    |       extensions:                         |
      |                                    |         code: INVALID_PAYLOAD             |
      | as: lifecycle-86-token             | code: 400                                 |+
      | method: POST                       | body:                                     |
      | path: /subscriptions/beneficiaries |   errors:                                 |
      | payload:                           |     - message: >-                         |
      |   subscription: 86                 |         Plan "plan-86" allows 2           |
      |   user: <other_86>                 |         beneficiaries, all taken          |
      |                                    |       extensions:                         |
      |                                    |         code: BENEFICIARIES_MAX_REACHED   |
      | as: lifecycle-friend-86-token      | code: 404                                 |+
      | method: POST                       | body:                                     |
      | path: /subscriptions/cancel        |   errors:                                 |
      |                                    |     - message: >-                         |
      |                                    |         No ongoing subscription to cancel |
      |                                    |       extensions:                         |
      |                                    |         code: NO_SUBSCRIPTION_TO_CANCEL   |
    Then this access is eventually stored:
      | user        | policy      | managed_by              |
      | <friend_86> | <policy_86> | @scalabus/subscriptions |
    And the beneficiaries of subscription sub_seats are eventually:
      | user        |
      | <user_86>   |
      | <friend_86> |
    When these requests get these responses:
      | request                            | response  |
      | method: DELETE                     | code: 204 |+
      | path: /users/<friend_86>           |           |
      | as: lifecycle-86-token             | code: 200 |+
      | method: POST                       |           |
      | path: /subscriptions/beneficiaries |           |
      | payload:                           |           |
      |   subscription: 86                 |           |
      |   user: <other_86>                 |           |
    Then the beneficiaries of subscription sub_seats are eventually:
      | user       |
      | <user_86>  |
      |            |
      | <other_86> |

  Scenario: a deleted beneficiary row takes its access along
    Given these pending subscriptions, each with its own plan:
      | id | provider | manager | beneficiaries_max | plan_status |
      | 87 | mollie   | 87      | 1                 | active      |
    And Mollie holds this subscription:
      | column                | value       |
      | payment               | tr_removed  |
      | customer              | cst_removed |
      | subscription          | sub_removed |
      | directus_subscription | 87          |
      | status                | active      |
    When Mollie sends these events:
      | type         | entity     |
      | payment.paid | tr_removed |
    Then this access is eventually stored:
      | user      | policy      | managed_by              |
      | <user_87> | <policy_87> | @scalabus/subscriptions |
    When these requests get these responses:
      | request                                 | response  |
      | method: DELETE                          | code: 204 |+
      | path: /items/subscription_beneficiaries |           |
      | payload:                                |           |
      |   query:                                |           |
      |     filter:                             |           |
      |       subscription:                     |           |
      |         _eq: 87                         |           |
    Then this user eventually holds no access:
      | user      |
      | <user_87> |

  Scenario: a beneficiary's user cannot change, the access stays with its user
    Given these pending subscriptions, each with its own plan:
      | id | provider | manager | beneficiaries_max | plan_status |
      | 97 | mollie   | 97      | 1                 | active      |
    And Mollie holds this subscription:
      | column                | value      |
      | payment               | tr_reuser  |
      | customer              | cst_reuser |
      | subscription          | sub_reuser |
      | directus_subscription | 97         |
      | status                | active     |
    When Mollie sends these events:
      | type         | entity    |
      | payment.paid | tr_reuser |
    Then this access is eventually stored:
      | user      | policy      | managed_by              |
      | <user_97> | <policy_97> | @scalabus/subscriptions |
    When these requests get these responses:
      | request                                 | response                         |
      | method: PATCH                           | code: 400                        |+
      | path: /items/subscription_beneficiaries | body:                            |
      | payload:                                |   errors:                        |
      |   query:                                |     - message: >-                |
      |     filter:                             |         Invalid payload. A       |
      |       subscription:                     |         beneficiary's "user"     |
      |         _eq: 97                         |         cannot change: delete    |
      |   data:                                 |         the beneficiary and add  |
      |     user: <user_98>                     |         the new one.             |
      |                                         |       extensions:                |
      |                                         |         code: INVALID_PAYLOAD    |
    Then this access is eventually stored:
      | user      | policy      | managed_by              |
      | <user_97> | <policy_97> | @scalabus/subscriptions |

  Scenario: a PATCH cannot move a beneficiary to another subscription
    Given these pending subscriptions, each with its own plan:
      | id | provider | manager | beneficiaries_max | plan_status |
      | 98 | mollie   | 98      | 1                 | active      |
      | 99 | mollie   | 99      | 2                 | active      |
    When these requests get these responses:
      | request                                 | response                         |
      | method: PATCH                           | code: 400                        |+
      | path: /items/subscription_beneficiaries | body:                            |
      | payload:                                |   errors:                        |
      |   query:                                |     - message: >-                |
      |     filter:                             |         Invalid payload. A       |
      |       subscription:                     |         beneficiary's            |
      |         _eq: 98                         |         "subscription" cannot    |
      |   data:                                 |         change: delete the       |
      |     subscription: 99                    |         beneficiary and add the  |
      |                                         |         new one.                 |
      |                                         |       extensions:                |
      |                                         |         code: INVALID_PAYLOAD    |

  Scenario: a client sends a beneficiary back whole, its user unchanged
    Given these pending subscriptions, each with its own plan:
      | id | provider | manager | beneficiaries_max | plan_status |
      | 96 | mollie   | 96      | 1                 | active      |
    When these requests get these responses:
      | request                                 | response  |
      | method: PATCH                           | code: 200 |+
      | path: /items/subscription_beneficiaries |           |
      | payload:                                |           |
      |   query:                                |           |
      |     filter:                             |           |
      |       subscription:                     |           |
      |         _eq: 96                         |           |
      |   data:                                 |           |
      |     subscription: 96                    |           |
      |     user: <user_96>                     |           |

  Scenario: a resumed row's seats stay, with the access its resume shares
    Given these pending subscriptions, each with its own plan:
      | id | provider | manager | beneficiaries_max | plan_status |
      | 88 | mollie   | 88      | 1                 | active      |
    And Mollie holds this subscription:
      | column                | value      |
      | payment               | tr_kept    |
      | customer              | cst_kept   |
      | subscription          | sub_kept   |
      | directus_subscription | 88         |
      | status                | canceled   |
      | paid_at               | 2099-01-01 |
    And Mollie holds this mandate:
      | column   | value    |
      | mandate  | mdt_kept |
      | customer | cst_kept |
      | status   | valid    |
    When Mollie sends these events:
      | type         | entity  |
      | payment.paid | tr_kept |
    Then subscription sub_kept is eventually stored:
      | status | cancel_at_period_end | current_period_end       |
      | active | true                 | 2099-02-01T00:00:00.000Z |
    When these requests get these responses:
      | request                     | response  |
      | as: lifecycle-88-token      | code: 204 |+
      | method: POST                |           |
      | path: /subscriptions/resume |           |
    Then Mollie eventually received this subscription for cst_kept:
      | field       | value                                               |
      | amount      | {"currency":"EUR","value":"10.00"}                  |
      | interval    | 1 month                                             |
      | description | Subscription 88                                     |
      | mandateId   | mdt_kept                                            |
      | startDate   | 2099-02-01                                          |
      | metadata    | {"directus_subscription":"88","resumes":"sub_kept"} |
    And subscription sub_kept_2 eventually continues sub_kept
    And this access is eventually stored:
      | user      | policy      | managed_by              |
      | <user_88> | <policy_88> | @scalabus/subscriptions |
    And the beneficiaries of subscription sub_kept are eventually:
      | user      | access           |
      | <user_88> | <granted_access> |
    And the beneficiaries of subscription sub_kept_2 are eventually:
      | user      | access           |
      | <user_88> | <granted_access> |
    When these requests get these responses:
      | request                                 | response  |
      | method: DELETE                          | code: 403 |+
      | path: /items/subscription_beneficiaries |           |
      | payload:                                |           |
      |   query:                                |           |
      |     filter:                             |           |
      |       subscription:                     |           |
      |         _eq: 88                         |           |
    Then the beneficiaries of subscription sub_kept_2 are eventually:
      | user      | access           |
      | <user_88> | <granted_access> |
    And this access is eventually stored:
      | user      | policy      | managed_by              |
      | <user_88> | <policy_88> | @scalabus/subscriptions |

  Scenario: Stripe signs its webhooks, cancels at period end, and can lose a subscription
    Given these pending subscriptions, each with its own plan:
      | id | provider | manager | beneficiaries_max | plan_status |
      | 91 | stripe   | 91      | 1                 | active      |
    And Stripe holds this subscription:
      | column                | value      |
      | subscription          | sub_stripe |
      | customer              | cus_stripe |
      | directus_subscription | 91         |
      | status                | active     |
    And Stripe holds this subscription:
      | column                | value       |
      | subscription          | sub_unbound |
      | customer              | cus_unbound |
      | directus_subscription |             |
      | status                | active      |
    When these requests get these responses:
      | request                              | response                                 |
      | as: public                           | code: 400                                |+
      | method: POST                         | body:                                    |
      | path: /subscriptions/webhooks/stripe |   errors:                                |
      | payload:                             |   - message: >-                          |
      |   id: evt_unsigned                   |       Webhook from "stripe" refused:     |
      |                                      |       expected one "stripe-signature"    |
      |                                      |       header, got null                   |
      |                                      |     extensions:                          |
      |                                      |       code: SUBSCRIPTION_WEBHOOK_REFUSED |
      | as: public                           | code: 400                                |+
      | method: POST                         | body:                                    |
      | path: /subscriptions/webhooks/stripe |   errors:                                |
      | headers:                             |   - message: >-                          |
      |   stripe-signature: t=1,v1=bad       |       Webhook from "stripe" refused: the |
      | payload:                             |       "stripe-signature" header does not |
      |   id: evt_forged                     |       sign the body                      |
      |                                      |     extensions:                          |
      |                                      |       code: SUBSCRIPTION_WEBHOOK_REFUSED |
    And Stripe sends these events:
      | type             | subscription |
      | customer.created | sub_ignored  |
    Then the sync queue eventually holds no row for sub_ignored
    And the instance eventually logged:
      """
      Webhook from "stripe" ignored: event type "customer.created" is not
      handled
      """
    When Stripe sends these events:
      | type                          | subscription |
      | customer.subscription.updated | sub_unbound  |
    Then the sync queue eventually holds no row for sub_unbound
    And the instance eventually logged:
      """
      Subscription sync of "stripe" "sub_unbound" dropped: "\"stripe\"
      subscription \"sub_unbound\" names no pending subscription: its metadata
      \"directus_subscription\" is null"
      """
    When Stripe sends these events:
      | type                          | subscription |
      | customer.subscription.updated | sub_stripe   |
    Then this access is eventually stored:
      | user      | policy      | managed_by              |
      | <user_91> | <policy_91> | @scalabus/subscriptions |
    When these requests get these responses:
      | request                     | response  |
      | as: lifecycle-91-token      | code: 204 |+
      | method: POST                |           |
      | path: /subscriptions/cancel |           |
    Then the providers eventually received these writes:
      | method | path                         | body                      |
      | POST   | /v1/subscriptions/sub_stripe | cancel_at_period_end=true |
    And subscription sub_stripe is eventually stored:
      | status | cancel_at_period_end | current_period_end       |
      | active | true                 | 2099-01-01T00:00:00.000Z |
    And these sync queue rows are eventually stored:
      | resource_id | pending | attempts | last_error |
      | sub_stripe  | false   | 0        |            |
    And this access is eventually stored:
      | user      | policy      | managed_by              |
      | <user_91> | <policy_91> | @scalabus/subscriptions |
    When Stripe no longer holds subscription sub_stripe
    And Stripe sends these events:
      | type                          | subscription |
      | customer.subscription.deleted | sub_stripe   |
    Then this user eventually holds no access:
      | user      |
      | <user_91> |
    And the events of subscription sub_stripe are eventually:
      | source           | status   | cancel_at_period_end | user      |
      | sync             | active   | false                |           |
      | user             | active   | true                 | <user_91> |
      | provider_missing | canceled | true                 |           |
    And the sync queue eventually holds no row for sub_stripe

  Scenario: Stripe cancels at once a subscription set to end: its access goes at once
    Given these pending subscriptions, each with its own plan:
      | id | provider | manager | beneficiaries_max | plan_status |
      | 92 | stripe   | 92      | 1                 | active      |
    And Stripe holds this subscription:
      | column                | value   |
      | subscription          | sub_now |
      | customer              | cus_now |
      | directus_subscription | 92      |
      | status                | active  |
      | cancel_at_period_end  | true    |
    When Stripe sends these events:
      | type                          | subscription |
      | customer.subscription.updated | sub_now      |
    Then this access is eventually stored:
      | user      | policy      | managed_by              |
      | <user_92> | <policy_92> | @scalabus/subscriptions |
    When Stripe holds this subscription:
      | column                | value    |
      | subscription          | sub_now  |
      | customer              | cus_now  |
      | directus_subscription | 92       |
      | status                | canceled |
      | cancel_at_period_end  | true     |
    And Stripe sends these events:
      | type                          | subscription |
      | customer.subscription.deleted | sub_now      |
    Then subscription sub_now is eventually stored:
      | status   | cancel_at_period_end | current_period_end       |
      | canceled | false                | 2099-01-01T00:00:00.000Z |
    And this user eventually holds no access:
      | user      |
      | <user_92> |

  Scenario: a user takes back a Stripe cancel: the same subscription goes on
    Given these pending subscriptions, each with its own plan:
      | id | provider | manager | beneficiaries_max | plan_status |
      | 93 | stripe   | 93      | 1                 | active      |
    And Stripe holds this subscription:
      | column                | value        |
      | subscription          | sub_takeback |
      | customer              | cus_takeback |
      | directus_subscription | 93           |
      | status                | active       |
      | cancel_at_period_end  | true         |
    When Stripe sends these events:
      | type                          | subscription |
      | customer.subscription.updated | sub_takeback |
    Then subscription sub_takeback is eventually stored:
      | status | cancel_at_period_end | current_period_end       |
      | active | true                 | 2099-01-01T00:00:00.000Z |
    When these requests get these responses:
      | request                     | response  |
      | as: lifecycle-93-token      | code: 204 |+
      | method: POST                |           |
      | path: /subscriptions/resume |           |
    Then the providers eventually received these writes:
      | method | path                           | body                       |
      | POST   | /v1/subscriptions/sub_takeback | cancel_at_period_end=false |
    And subscription sub_takeback is eventually stored:
      | status | cancel_at_period_end | current_period_end       |
      | active | false                | 2099-01-01T00:00:00.000Z |
    And the events of subscription sub_takeback are eventually:
      | source | status | cancel_at_period_end | user      |
      | sync   | active | true                 |           |
      | user   | active | false                | <user_93> |
    And this access is eventually stored:
      | user      | policy      | managed_by              |
      | <user_93> | <policy_93> | @scalabus/subscriptions |
    And these requests get these responses:
      | request                     | response                                |
      | as: lifecycle-93-token      | code: 404                               |+
      | method: POST                | body:                                   |
      | path: /subscriptions/resume |   errors:                               |
      |                             |     - message: >-                       |
      |                             |         No canceled subscription to     |
      |                             |         resume                          |
      |                             |       extensions:                       |
      |                             |         code: NO_SUBSCRIPTION_TO_RESUME |

  Scenario: each sync announces the access it changed to the extensions listening
    Given these pending subscriptions, each with its own plan:
      | id | provider | manager | beneficiaries_max | plan_status |
      | 95 | mollie   | 95      | 1                 | active      |
    And Mollie holds this subscription:
      | column                | value      |
      | payment               | tr_synced  |
      | customer              | cst_synced |
      | subscription          | sub_synced |
      | directus_subscription | 95         |
      | status                | active     |
    When Mollie sends these events:
      | type         | entity    |
      | payment.paid | tr_synced |
    Then the instance eventually logged:
      """
      subscriptions.synced subscription=95 provider="mollie" status="active"
      access="granted" granted=["<user_95>"] revoked=[]
      """
    When Mollie holds this subscription:
      | column                | value      |
      | payment               | tr_synced  |
      | customer              | cst_synced |
      | subscription          | sub_synced |
      | directus_subscription | 95         |
      | status                | canceled   |
      | paid_at               | 2020-01-01 |
    And Mollie sends these events:
      | type         | entity    |
      | payment.paid | tr_synced |
    Then the instance eventually logged:
      """
      subscriptions.synced subscription=95 provider="mollie" status="canceled"
      access="revoked" granted=[] revoked=["<user_95>"]
      """

  Scenario: the Mollie webhook setup runs before the bundle has its webhook secret
    When the CLI runs subscriptions mollie-setup-webhook --help with these variables:
      | variable                             | value |
      | SUBSCRIPTIONS_MOLLIE_WEBHOOK_SECRETS |       |
      | EXTENSIONS_MUST_LOAD                 | true  |
    Then the CLI exited with 0, having logged:
      """
      Usage: directus subscriptions mollie-setup-webhook [options]
      """
