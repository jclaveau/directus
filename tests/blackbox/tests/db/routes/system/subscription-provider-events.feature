Feature: A provider's events on a subscription, as the subscriptions bundle syncs them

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
  - A Mollie holding's `checkout_paid_at` is the date of its checkout's first
    payment, paid, which the customer's payments list; without it, they list
    none.
  - The instance's `SUBSCRIPTIONS_MOLLIE_WEBHOOK_SECRETS` lists
    `mollie_secret_blackbox`, then `mollie_secret_old`.
  - `Mollie sends these events` posts one next-gen event per row, signed with
    `mollie_secret_blackbox`; `entity` is its `entityId`. `these Mollie events
    get these responses` signs each event with the `secret` its cell names.
  - A `<name>` stands for one uuid, the same in the tables and the requests.
  - `received these writes` reads what the providers received since it last read.
    A `write` cell is the YAML of one write; a write without `body` has none.
  - A `Scenario Outline` runs once per provider of its `Examples`. `the
    provider` is the provider of its pending subscriptions: a table with a
    `mollie` and a `stripe` column is read in that provider's column, an empty
    cell leaving its row out, and a table with a `provider` column keeps that
    provider's rows.

  Scenario Outline: a suspended <provider> subscription paid again gets its access back
    Given these pending subscriptions, each with its own plan:
      | id   | provider   | manager | beneficiaries_max | plan_status |
      | <id> | <provider> | <id>    | 1                 | active      |
    And the provider holds this subscription:
      | column                | mollie           | stripe           |
      | payment               | tr_resumed_<id>  |                  |
      | customer              | cst_resumed_<id> | cus_resumed_<id> |
      | subscription          | sub_resumed_<id> | sub_resumed_<id> |
      | directus_subscription | <id>             | <id>             |
      | status                | suspended        | unpaid           |
    When the provider sends these events:
      | provider | type                          | entity           |
      | mollie   | payment.paid                  | tr_resumed_<id>  |
      | stripe   | customer.subscription.updated | sub_resumed_<id> |
    Then subscription sub_resumed_<id> is eventually stored:
      | provider | status    |
      | mollie   | suspended |
      | stripe   | unpaid    |
    And the beneficiaries of subscription sub_resumed_<id> are eventually:
      | user        | access |
      | <user_<id>> |        |
    When the provider holds this subscription:
      | column                | mollie           | stripe           |
      | payment               | tr_resumed_<id>  |                  |
      | customer              | cst_resumed_<id> | cus_resumed_<id> |
      | subscription          | sub_resumed_<id> | sub_resumed_<id> |
      | directus_subscription | <id>             | <id>             |
      | status                | active           | active           |
    And the provider sends these events:
      | provider | type                          | entity           |
      | mollie   | payment.paid                  | tr_resumed_<id>  |
      | stripe   | customer.subscription.updated | sub_resumed_<id> |
    Then this access is eventually stored:
      | user        | policy        | managed_by              |
      | <user_<id>> | <policy_<id>> | @scalabus/subscriptions |

    Examples:
      | provider | id |
      | mollie   | 33 |
      | stripe   | 36 |

  Scenario Outline: archiving a <provider> plan ends its subscriptions once confirmed
    Given these pending subscriptions, each with its own plan:
      | id      | provider   | manager | beneficiaries_max | plan_status |
      | <id>    | <provider> | <id>    | 1                 | active      |
      | <other> | <provider> | <other> | 1                 | active      |
    And the provider holds this subscription:
      | column                | mollie            | stripe            |
      | payment               | tr_archived_<id>  |                   |
      | customer              | cst_archived_<id> | cus_archived_<id> |
      | subscription          | sub_archived_<id> | sub_archived_<id> |
      | directus_subscription | <id>              | <id>              |
      | status                | active            | active            |
      | paid_at               | 2099-01-01        |                   |
    When the provider sends these events:
      | provider | type                          | entity            |
      | mollie   | payment.paid                  | tr_archived_<id>  |
      | stripe   | customer.subscription.updated | sub_archived_<id> |
    Then subscription sub_archived_<id> is eventually stored:
      | status | cancel_at_period_end |
      | active | false                |
    And these requests get these responses:
      | request                                    | response                           |
      | as: lifecycle-<id>-token                   | code: 403                          |+
      | method: POST                               | body:                              |
      | path: /subscriptions/plans/<id>/archive    |   errors:                          |
      |                                            |     - message: >-                  |
      |                                            |         You don't have permission  |
      |                                            |         to access this.            |
      |                                            |       extensions:                  |
      |                                            |         code: FORBIDDEN            |
      | method: POST                               | code: 403                          |+
      | path: /subscriptions/plans/999/archive     | body:                              |
      |                                            |   errors:                          |
      |                                            |     - message: >-                  |
      |                                            |         You don't have permission  |
      |                                            |         to access this.            |
      |                                            |       extensions:                  |
      |                                            |         code: FORBIDDEN            |
      | method: POST                               | code: 400                          |+
      | path: /subscriptions/plans/one/archive     | body:                              |
      |                                            |   errors:                          |
      |                                            |     - message: >-                  |
      |                                            |         Invalid payload. Plan id   |
      |                                            |         "one" must be an integer.  |
      |                                            |       extensions:                  |
      |                                            |         code: INVALID_PAYLOAD      |
      | method: POST                               | code: 400                          |+
      | path: /subscriptions/plans/<id>/archive    | body:                              |
      |                                            |   errors:                          |
      |                                            |     - message: >-                  |
      |                                            |         Invalid payload. Type "End |
      |                                            |         1 subscription and lose    |
      |                                            |         this customer" in          |
      |                                            |         "confirmation".            |
      |                                            |       extensions:                  |
      |                                            |         code: INVALID_PAYLOAD      |
      | method: POST                               | code: 200                          |+
      | path: /subscriptions/plans/<other>/archive | body:                              |
      |                                            |   data:                            |
      |                                            |     status: archived               |
      |                                            |     ending_subscriptions: 0        |
      | method: POST                               | code: 200                          |+
      | path: /subscriptions/plans/<id>/archive    | body:                              |
      | payload:                                   |   data:                            |
      |   confirmation: >-                         |     status: archived               |
      |     End 1 subscription and lose this       |     ending_subscriptions: 1        |
      |     customer                               |                                    |
      | method: GET                                | code: 200                          |+
      | path: /items/subscription_plans/<id>       | body:                              |
      |                                            |   data:                            |
      |                                            |     status: archived               |
    Then the providers eventually received these writes:
      | provider | write                                                                |
      | mollie   | method: DELETE                                                       |+
      |          | path: /v2/customers/cst_archived_<id>/subscriptions/sub_archived_<id> |
      | stripe   | method: POST                                                         |+
      |          | path: /v1/subscriptions/sub_archived_<id>                            |
      |          | body: cancel_at_period_end=true                                      |
    And the events of subscription sub_archived_<id> are eventually:
      | provider | source        | status | cancel_at_period_end |
      | mollie   | sync          | active | false                |
      | mollie   | plan_archived | active | true                 |
      | mollie   | sync          | active | true                 |
      | stripe   | sync          | active | false                |
      | stripe   | plan_archived | active | true                 |
    And this access is eventually stored:
      | user        | policy        | managed_by              |
      | <user_<id>> | <policy_<id>> | @scalabus/subscriptions |

    Examples:
      | provider | id | other |
      | mollie   | 41 | 42    |
      | stripe   | 43 | 44    |

  Scenario Outline: a deleted user's <provider> subscription is canceled at its provider
    Given these pending subscriptions, each with its own plan:
      | id   | provider   | manager | beneficiaries_max | plan_status |
      | <id> | <provider> | <id>    | 1                 | active      |
    And the provider holds this subscription:
      | column                | mollie           | stripe           |
      | payment               | tr_deleted_<id>  |                  |
      | customer              | cst_deleted_<id> | cus_deleted_<id> |
      | subscription          | sub_deleted_<id> | sub_deleted_<id> |
      | directus_subscription | <id>             | <id>             |
      | status                | active           | active           |
    When the provider sends these events:
      | provider | type                          | entity           |
      | mollie   | payment.paid                  | tr_deleted_<id>  |
      | stripe   | customer.subscription.updated | sub_deleted_<id> |
    Then this access is eventually stored:
      | user        | policy        | managed_by              |
      | <user_<id>> | <policy_<id>> | @scalabus/subscriptions |
    When these requests get these responses:
      | request                  | response  |
      | method: DELETE           | code: 204 |+
      | path: /users/<user_<id>> |           |
    And the provider sends these events:
      | provider | type                          | entity           |
      | mollie   | payment.paid                  | tr_deleted_<id>  |
      | stripe   | customer.subscription.updated | sub_deleted_<id> |
    Then the providers eventually received these writes:
      | provider | write                                                              |
      | mollie   | method: DELETE                                                     |+
      |          | path: /v2/customers/cst_deleted_<id>/subscriptions/sub_deleted_<id> |
      | stripe   | method: POST                                                       |+
      |          | path: /v1/subscriptions/sub_deleted_<id>                           |
      |          | body: cancel_at_period_end=true                                    |
    And subscription sub_deleted_<id> is eventually stored:
      | status | cancel_at_period_end |
      | active | true                 |
    And the beneficiaries of subscription sub_deleted_<id> are eventually:
      | user | access |
      |      |        |
    And the events of subscription sub_deleted_<id> are eventually:
      | source       | status | cancel_at_period_end |
      | sync         | active | false                |
      | user_deleted | active | true                 |

    Examples:
      | provider | id |
      | mollie   | 51 |
      | stripe   | 52 |

  Scenario Outline: a subscription <provider> no longer holds is closed, its row stays
    Given these pending subscriptions, each with its own plan:
      | id   | provider   | manager | beneficiaries_max | plan_status |
      | <id> | <provider> | <id>    | 1                 | active      |
    And the provider holds this subscription:
      | column                | mollie        | stripe        |
      | payment               | tr_gone_<id>  |               |
      | customer              | cst_gone_<id> | cus_gone_<id> |
      | subscription          | sub_gone_<id> | sub_gone_<id> |
      | directus_subscription | <id>          | <id>          |
      | status                | active        | active        |
    When the provider sends these events:
      | provider | type                          | entity        |
      | mollie   | payment.paid                  | tr_gone_<id>  |
      | stripe   | customer.subscription.updated | sub_gone_<id> |
    Then this access is eventually stored:
      | user        | policy        | managed_by              |
      | <user_<id>> | <policy_<id>> | @scalabus/subscriptions |
    When the provider no longer holds subscription sub_gone_<id>
    And the provider sends these events:
      | provider | type                          | entity        |
      | mollie   | payment.paid                  | tr_gone_<id>  |
      | stripe   | customer.subscription.deleted | sub_gone_<id> |
    Then this user eventually holds no access:
      | user        |
      | <user_<id>> |
    And the events of subscription sub_gone_<id> are eventually:
      | source           | status   | cancel_at_period_end |
      | sync             | active   | false                |
      | provider_missing | canceled | false                |
    And the sync queue eventually holds no row for this resource:
      | provider | resource_id   |
      | mollie   | tr_gone_<id>  |
      | stripe   | sub_gone_<id> |

    Examples:
      | provider | id |
      | mollie   | 61 |
      | stripe   | 62 |

  Scenario: a webhook is refused or dropped without granting anything
    Given these pending subscriptions, each with its own plan:
      | id | provider | manager | beneficiaries_max | plan_status |
      | 63 | mollie   | 63      | 1                 | active      |
    And Mollie holds this subscription:
      | column                | value     |
      | payment               | tr_first  |
      | customer              | cst_first |
      | subscription          |           |
      | directus_subscription | 63        |
      | status                | active    |
    And Mollie holds this subscription:
      | column                | value     |
      | payment               | tr_stray  |
      | customer              | cst_stray |
      | subscription          | sub_stray |
      | directus_subscription |           |
      | status                | active    |
    When these requests get these responses:
      | request                              | response                                 |
      | as: public                           | code: 200                                |+
      | method: POST                         |                                          |
      | path: /subscriptions/webhooks/mollie |                                          |
      | as: public                           | code: 401                                |+
      | method: POST                         | body:                                    |
      | path: /subscriptions/webhooks/mollie |  errors:                                 |
      | payload: id=tr_first                 |  - message: >-                           |
      |                                      |      Webhook from "mollie" refused:      |
      |                                      |      expected one "x-mollie-signature"   |
      |                                      |      header, got null                    |
      |                                      |    extensions:                           |
      |                                      |      code: SUBSCRIPTION_WEBHOOK_UNSIGNED |
      | as: public                           | code: 401                                |+
      | method: POST                         | body:                                    |
      | path: /subscriptions/webhooks/mollie |  errors:                                 |
      | headers:                             |  - message: >-                           |
      |   x-mollie-signature: sha256=forged  |      Webhook from "mollie" refused: the  |
      | payload:                             |      "x-mollie-signature" header does    |
      |   type: payment.paid                 |      not sign the body                   |
      |   entityId: tr_first                 |    extensions:                           |
      |                                      |      code: SUBSCRIPTION_WEBHOOK_UNSIGNED |
      | as: public                           | code: 404                                |+
      | method: POST                         | body:                                    |
      | path: /subscriptions/webhooks/paddle |  errors:                                 |
      | payload: id=tr_first                 |  - message: >-                           |
      |                                      |      Subscription provider "paddle" is   |
      |                                      |      not enabled                         |
      |                                      |    extensions:                           |
      |                                      |      code: UNKNOWN_SUBSCRIPTION_PROVIDER |
    And Mollie sends these events:
      | type            | entity   |
      | hook.ping       |          |
      | refund.refunded | re_stray |
      | payment.paid    | tr_first |
      | payment.paid    | tr_stray |
    Then the sync queue eventually holds no row for tr_first
    And the sync queue eventually holds no row for tr_stray
    And the instance eventually logged:
      """
      Subscription sync of "mollie" "tr_stray" dropped: "\"mollie\"
      subscription \"sub_stray\" names no pending subscription: its metadata
      \"directus_subscription\" is null"
      """
    And the instance eventually logged:
      """
      Webhook from "mollie" ignored: event type "refund.refunded" names no
      payment
      """
    And this user eventually holds no access:
      | user      |
      | <user_63> |

  Scenario: an event signed with any secret listed is synced, so a secret can rotate
    Given these pending subscriptions, each with its own plan:
      | id | provider | manager | beneficiaries_max | plan_status |
      | 64 | mollie   | 64      | 1                 | active      |
    And Mollie holds this subscription:
      | column                | value      |
      | payment               | tr_rotate  |
      | customer              | cst_rotate |
      | subscription          | sub_rotate |
      | directus_subscription | 64         |
      | status                | active     |
      | paid_at               | 2099-01-01 |
    When these Mollie events get these responses:
      | event                          | response                                 |
      | secret: mollie_secret_unlisted | code: 401                                |+
      | type: payment.paid             | body:                                    |
      | entityId: tr_rotate            |  errors:                                 |
      |                                |  - message: >-                           |
      |                                |      Webhook from "mollie" refused: the  |
      |                                |      "x-mollie-signature" header does    |
      |                                |      not sign the body                   |
      |                                |    extensions:                           |
      |                                |      code: SUBSCRIPTION_WEBHOOK_UNSIGNED |
      | secret: mollie_secret_old      | code: 200                                |+
      | type: payment.paid             |                                          |
      | entityId: tr_rotate            |                                          |
    Then this access is eventually stored:
      | user      | policy      | managed_by              |
      | <user_64> | <policy_64> | @scalabus/subscriptions |

  Scenario: a Mollie subscription not charged yet starts at its checkout's payment
    Given these pending subscriptions, each with its own plan:
      | id  | provider | manager | beneficiaries_max | plan_status |
      | 246 | mollie   | 246     | 1                 | active      |
    And Mollie holds this subscription:
      | column                | value      |
      | payment               | tr_opened  |
      | customer              | cst_opened |
      | subscription          | sub_opened |
      | directus_subscription | 246        |
      | status                | active     |
      | checkout_paid_at      | 2098-11-15 |
    When Mollie sends these events:
      | type         | entity    |
      | payment.paid | tr_opened |
    Then subscription sub_opened is eventually stored:
      | status | current_period_start     | current_period_end       |
      | active | 2098-11-15T00:00:00.000Z | 2099-01-01T00:00:00.000Z |

  Scenario: a signed event the bundle cannot read is logged, kept and answered 200
    When these Mollie events get these responses:
      | event                          | response  |
      | secret: mollie_secret_blackbox | code: 200 |+
      | type: payment.paid             |           |
      | entityId: sub_unreadable       |           |
      | secret: mollie_secret_blackbox | code: 200 |+
      | entityId: tr_unreadable        |           |
    Then the sync queue eventually holds no row for sub_unreadable
    And the sync queue eventually holds no row for tr_unreadable
    And the instance eventually logged:
      """
      Webhook from "mollie" unreadable: event entityId "sub_unreadable" is not a
      payment id
      """
    And the instance eventually logged:
      """
      Webhook from "mollie" unreadable: event type null is not a string
      """
    And these unreadable webhooks are eventually stored:
      """
      - resource: event
        id: event_blackbox
        type: payment.paid
        entityId: sub_unreadable
      - resource: event
        id: event_blackbox
        entityId: tr_unreadable
      """

  Scenario: a failed sync keeps its error until a webhook retries it
    Given these pending subscriptions, each with its own plan:
      | id | provider | manager | beneficiaries_max | plan_status |
      | 71 | mollie   | 71      | 1                 | active      |
    And Mollie holds this subscription:
      | column                | value      |
      | payment               | tr_late_2  |
      | customer              | cst_late   |
      | subscription          | sub_late_2 |
      | directus_subscription | 71         |
      | status                | active     |
      | resumes               | sub_late   |
    When Mollie sends these events:
      | type         | entity    |
      | payment.paid | tr_late_2 |
    Then these sync queue rows are eventually stored:
      | resource_id | last_error                                                        |
      | tr_late_2   | Subscription "sub_late_2" resumes "sub_late", which is not stored |
    When Mollie holds this subscription:
      | column                | value      |
      | payment               | tr_late    |
      | customer              | cst_late   |
      | subscription          | sub_late   |
      | directus_subscription | 71         |
      | status                | canceled   |
      | paid_at               | 2099-01-01 |
    And Mollie sends these events:
      | type         | entity    |
      | payment.paid | tr_late   |
      | payment.paid | tr_late_2 |
    Then subscription sub_late_2 eventually continues sub_late
    And this access is eventually stored:
      | user      | policy      | managed_by              |
      | <user_71> | <policy_71> | @scalabus/subscriptions |
    And the sync queue eventually holds no row for tr_late_2

  Scenario: a webhook retries a parked sync
    Given these pending subscriptions, each with its own plan:
      | id | provider | manager | beneficiaries_max | plan_status |
      | 81 | mollie   | 81      | 1                 | active      |
    And the rows of subscription_sync_queue:
      | provider | resource_id | pending | attempts | next_attempt_at | last_error  |
      | mollie   | tr_parked   | false   | 48       | 2020-01-01      | Unreachable |
    And Mollie holds this subscription:
      | column                | value      |
      | payment               | tr_parked  |
      | customer              | cst_parked |
      | subscription          | sub_parked |
      | directus_subscription | 81         |
      | status                | active     |
    When Mollie sends these events:
      | type         | entity    |
      | payment.paid | tr_parked |
    Then this access is eventually stored:
      | user      | policy      | managed_by              |
      | <user_81> | <policy_81> | @scalabus/subscriptions |
    And the sync queue eventually holds no row for tr_parked
