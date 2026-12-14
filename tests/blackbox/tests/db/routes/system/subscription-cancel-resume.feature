Feature: A user cancels, takes back or resumes a subscription, and its access follows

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
  - A `Scenario Outline` runs once per provider of its `Examples`. `the
    provider` is the provider of its pending subscriptions: a table with a
    `mollie` and a `stripe` column is read in that provider's column, an empty
    cell leaving its row out, and a table with a `provider` column keeps that
    provider's rows.

  Scenario Outline: a <provider> user cancels, and keeps the access paid until period end
    Given these pending subscriptions, each with its own plan:
      | id      | provider   | manager | beneficiaries_max | plan_status |
      | <id>    | <provider> | <id>    | 1                 | active      |
      | <other> | <provider> | <other> | 1                 | active      |
    And the provider holds this subscription:
      | column                | mollie          | stripe          |
      | payment               | tr_cancel_<id>  |                 |
      | customer              | cst_cancel_<id> | cus_cancel_<id> |
      | subscription          | sub_cancel_<id> | sub_cancel_<id> |
      | directus_subscription | <id>            | <id>            |
      | status                | active          | active          |
      | paid_at               | 2099-01-01      |                 |
    When the provider sends these events:
      | provider | type                          | entity          |
      | mollie   | payment.paid                  | tr_cancel_<id>  |
      | stripe   | customer.subscription.updated | sub_cancel_<id> |
    Then this access is eventually stored:
      | user        | policy        | managed_by              |
      | <user_<id>> | <policy_<id>> | @scalabus/subscriptions |
    And these requests get these responses:
      | request                     | response                                  |
      | as: public                  | code: 403                                 |+
      | method: POST                | body:                                     |
      | path: /subscriptions/cancel |   errors:                                 |
      |                             |     - message: >-                         |
      |                             |         You don't have permission to      |
      |                             |         access this.                      |
      |                             |       extensions:                         |
      |                             |         code: FORBIDDEN                   |
      | as: lifecycle-<other>-token | code: 404                                 |+
      | method: POST                | body:                                     |
      | path: /subscriptions/cancel |   errors:                                 |
      |                             |     - message: >-                         |
      |                             |         No ongoing subscription to cancel |
      |                             |       extensions:                         |
      |                             |         code: NO_SUBSCRIPTION_TO_CANCEL   |
      | as: lifecycle-<id>-token    | code: 204                                 |+
      | method: POST                |                                           |
      | path: /subscriptions/cancel |                                           |
    Then the providers eventually received these writes:
      | provider | write                                                            |
      | mollie   | method: DELETE                                                   |+
      |          | path: /v2/customers/cst_cancel_<id>/subscriptions/sub_cancel_<id> |
      | stripe   | method: POST                                                     |+
      |          | path: /v1/subscriptions/sub_cancel_<id>                          |
      |          | body: cancel_at_period_end=true                                  |
    And subscription sub_cancel_<id> is eventually stored:
      | provider | status | cancel_at_period_end | current_period_end       |
      | mollie   | active | true                 | 2099-02-01T00:00:00.000Z |
      | stripe   | active | true                 | 2099-01-01T00:00:00.000Z |
    And the events of subscription sub_cancel_<id> are eventually:
      | provider | source | status | cancel_at_period_end | user        |
      | mollie   | sync   | active | false                |             |
      | mollie   | user   | active | true                 | <user_<id>> |
      | mollie   | sync   | active | true                 |             |
      | stripe   | sync   | active | false                |             |
      | stripe   | user   | active | true                 | <user_<id>> |
    And this access is eventually stored:
      | user        | policy        | managed_by              |
      | <user_<id>> | <policy_<id>> | @scalabus/subscriptions |
    And these requests get these responses:
      | request                     | response                                  |
      | as: lifecycle-<id>-token    | code: 404                                 |+
      | method: POST                | body:                                     |
      | path: /subscriptions/cancel |   errors:                                 |
      |                             |     - message: >-                         |
      |                             |         No ongoing subscription to cancel |
      |                             |       extensions:                         |
      |                             |         code: NO_SUBSCRIPTION_TO_CANCEL   |

    Examples:
      | provider | id | other |
      | mollie   | 21 | 22    |
      | stripe   | 29 | 30    |

  Scenario: a user takes back a Mollie cancel: a new subscription starts at period end
    Given these pending subscriptions, each with its own plan:
      | id | provider | manager | beneficiaries_max | plan_status |
      | 24 | mollie   | 24      | 1                 | active      |
    And Mollie holds this subscription:
      | column                | value      |
      | payment               | tr_resume  |
      | customer              | cst_resume |
      | subscription          | sub_resume |
      | directus_subscription | 24         |
      | status                | canceled   |
      | paid_at               | 2099-01-01 |
    And Mollie holds this mandate:
      | column   | value      |
      | mandate  | mdt_resume |
      | customer | cst_resume |
      | status   | valid      |
    When Mollie sends these events:
      | type         | entity    |
      | payment.paid | tr_resume |
    Then subscription sub_resume is eventually stored:
      | status | cancel_at_period_end | current_period_end       |
      | active | true                 | 2099-02-01T00:00:00.000Z |
    When these requests get these responses:
      | request                     | response  |
      | as: lifecycle-24-token      | code: 204 |+
      | method: POST                |           |
      | path: /subscriptions/resume |           |
    Then Mollie eventually received this subscription for cst_resume:
      | field       | value                                                 |
      | amount      | {"currency":"EUR","value":"10.00"}                    |
      | interval    | 1 month                                               |
      | description | Subscription 24                                       |
      | mandateId   | mdt_resume                                            |
      | startDate   | 2099-02-01                                            |
      | metadata    | {"directus_subscription":"24","resumes":"sub_resume"} |
    And subscription sub_resume_2 is eventually stored:
      | status | cancel_at_period_end | current_period_end       |
      | active | false                | 2099-02-01T00:00:00.000Z |
    And subscription sub_resume_2 eventually continues sub_resume
    And the events of subscription sub_resume are eventually:
      | source | status | cancel_at_period_end | user      |
      | sync   | active | true                 |           |
      | user   | active | true                 | <user_24> |
    And this access is eventually stored:
      | user      | policy      | managed_by              |
      | <user_24> | <policy_24> | @scalabus/subscriptions |
    And the beneficiaries of subscription sub_resume_2 are eventually:
      | user      | access           |
      | <user_24> | <granted_access> |
    And these requests get these responses:
      | request                     | response                                |
      | as: lifecycle-24-token      | code: 404                               |+
      | method: POST                | body:                                   |
      | path: /subscriptions/resume |   errors:                               |
      |                             |     - message: >-                       |
      |                             |         No canceled subscription to     |
      |                             |         resume                          |
      |                             |       extensions:                       |
      |                             |         code: NO_SUBSCRIPTION_TO_RESUME |

  Scenario: a resumed Mollie row is locked, a remove from its continuation revokes
    Given these pending subscriptions, each with its own plan:
      | id | provider | manager | beneficiaries_max | plan_status | custom_amount |
      | 89 | mollie   | 89      | 2                 | active      | 13            |
    And Mollie holds this subscription:
      | column                | value      |
      | payment               | tr_chain   |
      | customer              | cst_chain  |
      | subscription          | sub_chain  |
      | directus_subscription | 89         |
      | amount                | 13.00      |
      | status                | canceled   |
      | paid_at               | 2099-01-01 |
    And Mollie holds this mandate:
      | column   | value     |
      | mandate  | mdt_chain |
      | customer | cst_chain |
      | status   | valid     |
    When Mollie sends these events:
      | type         | entity   |
      | payment.paid | tr_chain |
    Then subscription sub_chain is eventually stored:
      | status | cancel_at_period_end | current_period_end       |
      | active | true                 | 2099-02-01T00:00:00.000Z |
    When these requests get these responses:
      | request                     | response  |
      | as: lifecycle-89-token      | code: 204 |+
      | method: POST                |           |
      | path: /subscriptions/resume |           |
    Then subscription sub_chain_2 eventually continues sub_chain
    And these requests get these responses:
      | request                       | response                     |
      | method: GET                   | code: 200                    |+
      | path: /items/subscriptions    | body:                        |
      | query:                        |   data:                      |
      |   fields: custom_amount       |     - custom_amount: "13.00" |
      |   filter:                     |                              |
      |     provider_subscription_id: |                              |
      |       _eq: sub_chain_2        |                              |
    And this access is eventually stored:
      | user      | policy      | managed_by              |
      | <user_89> | <policy_89> | @scalabus/subscriptions |
    And the beneficiaries of subscription sub_chain_2 are eventually:
      | user      | access           |
      | <user_89> | <granted_access> |
    When these requests get these responses:
      | request                            | response  |
      | as: lifecycle-89-token             | code: 403 |+
      | method: POST                       |           |
      | path: /subscriptions/beneficiaries |           |
      | payload:                           |           |
      |   subscription: 89                 |           |
      |   email: friend-89@example.com     |           |
    And these requests get these responses:
      | request                                 | response                          |
      | method: GET                             | code: 200                         |+
      | path: /items/subscriptions              | body:                             |
      | query:                                  |   data:                           |
      |   fields: id                            |     - id: <continuation_89>       |
      |   filter:                               |                                   |
      |     provider_subscription_id:           |                                   |
      |       _eq: sub_chain_2                  |                                   |
      | method: DELETE                          | code: 403                         |+
      | path: /items/subscription_beneficiaries | body:                             |
      | payload:                                |   errors:                         |
      |   query:                                |     - message: >-                 |
      |     filter:                             |         Subscription 89 was       |
      |       subscription:                     |         resumed as                |
      |         _eq: 89                         |         <continuation_89>         |
    And these requests get these responses:
      | request                                 | response  |
      | method: DELETE                          | code: 204 |+
      | path: /items/subscription_beneficiaries |           |
      | payload:                                |           |
      |   query:                                |           |
      |     filter:                             |           |
      |       subscription:                     |           |
      |         provider_subscription_id:       |           |
      |           _eq: sub_chain_2              |           |
    Then this user eventually holds no access:
      | user      |
      | <user_89> |

  Scenario: a user cancels their resume, then resumes the period still paid again
    Given these pending subscriptions, each with its own plan:
      | id | provider | manager | beneficiaries_max | plan_status |
      | 25 | mollie   | 25      | 1                 | active      |
    And Mollie holds this subscription:
      | column                | value      |
      | payment               | tr_twice   |
      | customer              | cst_twice  |
      | subscription          | sub_twice  |
      | directus_subscription | 25         |
      | status                | canceled   |
      | paid_at               | 2099-01-01 |
    And Mollie holds this mandate:
      | column   | value     |
      | mandate  | mdt_twice |
      | customer | cst_twice |
      | status   | valid     |
    When Mollie sends these events:
      | type         | entity   |
      | payment.paid | tr_twice |
    Then subscription sub_twice is eventually stored:
      | status | cancel_at_period_end | current_period_end       |
      | active | true                 | 2099-02-01T00:00:00.000Z |
    When these requests get these responses:
      | request                     | response  |
      | as: lifecycle-25-token      | code: 204 |+
      | method: POST                |           |
      | path: /subscriptions/resume |           |
    Then Mollie eventually received this subscription for cst_twice:
      | field       | value                                                |
      | amount      | {"currency":"EUR","value":"10.00"}                   |
      | interval    | 1 month                                              |
      | description | Subscription 25                                      |
      | mandateId   | mdt_twice                                            |
      | startDate   | 2099-02-01                                           |
      | metadata    | {"directus_subscription":"25","resumes":"sub_twice"} |
    And subscription sub_twice_2 is eventually stored:
      | status | cancel_at_period_end | current_period_end       |
      | active | false                | 2099-02-01T00:00:00.000Z |
    When these requests get these responses:
      | request                     | response  |
      | as: lifecycle-25-token      | code: 204 |+
      | method: POST                |           |
      | path: /subscriptions/cancel |           |
    Then the providers eventually received these writes:
      | method | path                                              | body |
      | DELETE | /v2/customers/cst_twice/subscriptions/sub_twice_2 |      |
    And subscription sub_twice_2 is eventually stored:
      | status   | cancel_at_period_end | current_period_end |
      | canceled | true                 |                    |
    When these requests get these responses:
      | request                     | response  |
      | as: lifecycle-25-token      | code: 204 |+
      | method: POST                |           |
      | path: /subscriptions/resume |           |
    Then Mollie eventually received this subscription for cst_twice:
      | field       | value                                                |
      | amount      | {"currency":"EUR","value":"10.00"}                   |
      | interval    | 1 month                                              |
      | description | Subscription 25                                      |
      | mandateId   | mdt_twice                                            |
      | startDate   | 2099-02-01                                           |
      | metadata    | {"directus_subscription":"25","resumes":"sub_twice"} |
    And subscription sub_twice_3 eventually continues sub_twice_2
    And this access is eventually stored:
      | user      | policy      | managed_by              |
      | <user_25> | <policy_25> | @scalabus/subscriptions |

  Scenario: a plan policy change moves the access a resumed subscription shares
    Given these pending subscriptions, each with its own plan:
      | id | provider | manager | beneficiaries_max | plan_status |
      | 26 | mollie   | 26      | 1                 | active      |
      | 27 | mollie   | 27      | 1                 | active      |
    And Mollie holds this subscription:
      | column                | value      |
      | payment               | tr_split   |
      | customer              | cst_split  |
      | subscription          | sub_split  |
      | directus_subscription | 26         |
      | status                | canceled   |
      | paid_at               | 2099-01-01 |
    And Mollie holds this mandate:
      | column   | value     |
      | mandate  | mdt_split |
      | customer | cst_split |
      | status   | valid     |
    When Mollie sends these events:
      | type         | entity   |
      | payment.paid | tr_split |
    Then subscription sub_split is eventually stored:
      | status | cancel_at_period_end | current_period_end       |
      | active | true                 | 2099-02-01T00:00:00.000Z |
    When these requests get these responses:
      | request                     | response  |
      | as: lifecycle-26-token      | code: 204 |+
      | method: POST                |           |
      | path: /subscriptions/resume |           |
    Then Mollie eventually received this subscription for cst_split:
      | field       | value                                                |
      | amount      | {"currency":"EUR","value":"10.00"}                   |
      | interval    | 1 month                                              |
      | description | Subscription 26                                      |
      | mandateId   | mdt_split                                            |
      | startDate   | 2099-02-01                                           |
      | metadata    | {"directus_subscription":"26","resumes":"sub_split"} |
    And subscription sub_split_2 eventually continues sub_split
    When these requests get these responses:
      | request                            | response  |
      | method: PATCH                      | code: 200 |+
      | path: /items/subscription_plans/26 |           |
      | payload:                           |           |
      |   policy: <policy_27>              |           |
    And Mollie sends these events:
      | type         | entity         |
      | payment.paid | tr_sub_split_2 |
    Then this access is eventually stored:
      | user      | policy      | managed_by              |
      | <user_26> | <policy_27> | @scalabus/subscriptions |
    When Mollie sends these events:
      | type         | entity   |
      | payment.paid | tr_split |
    Then the beneficiaries of subscription sub_split are eventually:
      | user      | access           |
      | <user_26> | <granted_access> |
    And this access is eventually stored:
      | user      | policy      | managed_by              |
      | <user_26> | <policy_27> | @scalabus/subscriptions |

  Scenario Outline: a <provider> manager of two subscriptions names the one to cancel
    Given these pending subscriptions, each with its own plan:
      | id       | provider   | manager | beneficiaries_max | plan_status |
      | <id>     | <provider> | <id>    | 1                 | active      |
      | <second> | <provider> | <id>    | 1                 | active      |
    And the provider holds this subscription:
      | column                | mollie          | stripe          |
      | payment               | tr_one_<id>     |                 |
      | customer              | cst_double_<id> | cus_double_<id> |
      | subscription          | sub_one_<id>    | sub_one_<id>    |
      | directus_subscription | <id>            | <id>            |
      | status                | active          | active          |
    And the provider holds this subscription:
      | column                | mollie          | stripe          |
      | payment               | tr_two_<id>     |                 |
      | customer              | cst_double_<id> | cus_double_<id> |
      | subscription          | sub_two_<id>    | sub_two_<id>    |
      | directus_subscription | <second>        | <second>        |
      | status                | active          | active          |
    When the provider sends these events:
      | provider | type                          | entity       |
      | mollie   | payment.paid                  | tr_one_<id>  |
      | mollie   | payment.paid                  | tr_two_<id>  |
      | stripe   | customer.subscription.updated | sub_one_<id> |
      | stripe   | customer.subscription.updated | sub_two_<id> |
    Then subscription sub_one_<id> is eventually stored:
      | status | cancel_at_period_end |
      | active | false                |
    And subscription sub_two_<id> is eventually stored:
      | status | cancel_at_period_end |
      | active | false                |
    And these requests get these responses:
      | request                     | response                                      |
      | as: lifecycle-<id>-token    | code: 409                                     |+
      | method: POST                | body:                                         |
      | path: /subscriptions/cancel |   errors:                                     |
      |                             |     - message: >-                             |
      |                             |         Found 2 ongoing subscriptions to      |
      |                             |         cancel, expected one                  |
      |                             |       extensions:                             |
      |                             |         code: SEVERAL_SUBSCRIPTIONS_TO_CANCEL |
      | as: lifecycle-<id>-token    | code: 204                                     |+
      | method: POST                |                                               |
      | path: /subscriptions/cancel |                                               |
      | payload:                    |                                               |
      |   subscription: <id>        |                                               |
    Then the providers eventually received these writes:
      | provider | write                                                         |
      | mollie   | method: DELETE                                                |+
      |          | path: /v2/customers/cst_double_<id>/subscriptions/sub_one_<id> |
      | stripe   | method: POST                                                  |+
      |          | path: /v1/subscriptions/sub_one_<id>                          |
      |          | body: cancel_at_period_end=true                               |
    And subscription sub_two_<id> is eventually stored:
      | status | cancel_at_period_end |
      | active | false                |

    Examples:
      | provider | id | second |
      | mollie   | 23 | 28     |
      | stripe   | 34 | 35     |

  Scenario: a canceled subscription whose paid period is over loses its access
    Given these pending subscriptions, each with its own plan:
      | id | provider | manager | beneficiaries_max | plan_status |
      | 31 | mollie   | 31      | 1                 | active      |
    And Mollie holds this subscription:
      | column                | value     |
      | payment               | tr_ended  |
      | customer              | cst_ended |
      | subscription          | sub_ended |
      | directus_subscription | 31        |
      | status                | active    |
    When Mollie sends these events:
      | type         | entity   |
      | payment.paid | tr_ended |
    Then this access is eventually stored:
      | user      | policy      | managed_by              |
      | <user_31> | <policy_31> | @scalabus/subscriptions |
    When Mollie holds this subscription:
      | column                | value      |
      | payment               | tr_ended   |
      | customer              | cst_ended  |
      | subscription          | sub_ended  |
      | directus_subscription | 31         |
      | status                | canceled   |
      | paid_at               | 2020-01-01 |
    And Mollie sends these events:
      | type         | entity   |
      | payment.paid | tr_ended |
    Then this user eventually holds no access:
      | user      |
      | <user_31> |
    And subscription sub_ended is eventually stored:
      | status   | cancel_at_period_end | current_period_end       |
      | canceled | true                 | 2020-02-01T00:00:00.000Z |
    And the beneficiaries of subscription sub_ended are eventually:
      | user      | access |
      | <user_31> |        |
