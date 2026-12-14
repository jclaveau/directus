---
name: project_directus_pr758_credit_choices
description: PR #758 subscriptions credit choices jean decided 2026-12-08 (14-33) + 2026-12-11 (34-36), incl. cross-group credit and exclusive_group
metadata:
  type: project
---

jean's picks on the #758 credit choices, 2026-12-08: 15 A, 17 C, 18 A, 19 B, 20 A,
21-25 A, 26 C, 27 A, 28 A, 29 A, 30 B (big.js), 32 now, 33 A; 14 settled by 33 A.

- **32 now:** the credit is per payer, across every `exclusive_group`, not per group.
  Only rows the payer already ended count (canceled or cancel_at_period_end); the
  credited row ends at the new row's sync (sync-subscription.ts), so no time is paid twice.
- **exclusive_group:** one running subscription per (payer, exclusive_group);
  composite FK (plan, exclusive_group) + partial unique index. Several per group → oos #793.
- **Refunds:** oos #794. 17 C: a refunded invoice gives no credit.
- **26 C:** the confirm route queues the Mollie payment lookup (one queue row per
  checkout) instead of reading Mollie inline.
- **2026-12-11, 34 A:** a Stripe preview adds the line "Credit kept for later
  payments" (credit beyond the plan), so the lines sum to due_today.
- **35 B:** 17 C with the old row's provider disabled → the stored paid invoice
  counts, a warning naming the row is logged; no 503, no lost credit.
- **36 A:** the preview returns `credited_at`, the checkout echoes it; older than
  1 h → 400 `"credited_at" is more than 1 hour old.` The 1 h caps the echoed
  time's age, NOT the credit (whole days → a forger gains 1 day at most).

- **2026-12-11, groups redesign:** 39 A a dedicated `subscription_exclusive_groups`
  table, plans.exclusive_group = nullable int FK; 38 B null = no group, still one
  running per plan (2nd partial unique (payer, plan) where group null); 40 now keep
  the copy on subscriptions (pg can't index across tables), named
  `exclusive_group_copy` (41 A, jean: the name must say it is denormalized);
  37 A a create filter fills the copy from the plan.

- **2026-12-12, 42 now:** the filter adds the copy BEFORE Directus's field check,
  so a role with field-limited create on subscriptions gets 403 unless it lists
  `exclusive_group_copy`; accepted (no such role ships; checkout/sync use knex),
  documented in the field note. No pg trigger.

- **2026-12-12, autoreview 2 A:** one pending subscription per payer, a partial
  unique on `payer` where status = 'pending'. A new checkout closes the old page
  at the provider through the old `provider_customer_id` (Stripe expires open
  sessions, Mollie cancels open payments), expires the old row, moves its credit.
  Mollie refusing the cancel → 400 "Pending subscription 602 is still open: pay
  it or wait for it to expire.", nothing changes. Mollie probe (run
  48953567286): an open first payment, no method or card, is NOT cancelable
  (isCancelable false, DELETE 422), so on Mollie the refusal is the normal path.
- **2026-12-12, autoreview 2 re-decided A (round 17), done in d7d02ced84:** no refusal. Stripe:
  expire the old session. Mollie: expire the old row with no Mollie call; a first
  payment paid on a row no longer pending starts nothing (today it starts the
  subscription whatever the status), is refunded in full and logged. Rejected:
  refuse until the old payment expires (blocks every 2nd Mollie checkout), and
  letting the late payment start the old row (2 subscriptions billed).
- **2026-12-12, autoreview 3 A (round 19), done in 8a308c2496:** a resume of a subscription whose
  credit a pending checkout takes expires that checkout and drops its credit,
  then resumes (was 409 CREDIT_TAKEN_RESUME for good: an abandoned in-page Mollie
  checkout makes no payment, so nothing expired it). Late payment → 2 A refund.
  Rejected: reconcile expiring pending rows past 30 days (payer waits 30 days).
- **2026-12-12, autoreview 6 A (round 21), done in c113430124:** the checkout locks the credited
  rows `forUpdate` (the resume already locks its row), so a concurrent resume and
  checkout of one credit serialize: checkout first → resume expires it (3 A);
  resume first → no credit (the row no longer ends). Rejected: no lock (both
  pass, the credit comes off a subscription that keeps billing).
- **2026-12-12, autoreview 7 A (round 22), done in e6347c3410:** the checkout
  reads the sold plan FOR SHARE on postgres (`selectSoldPlan`), so a plan PATCHed
  into a group waits, then copies the group onto the new row. Rejected: refusing
  the PATCH while the plan has a pending row (its unlocked check stays racy, and
  an abandoned in-page checkout blocks the PATCH for good).
- **2026-12-12, autoreview 8 A (round 20), done in c02ef7419f:** the plan's
  `exclusive_group` m2o dropdown sets `enableCreate: false`, since the PATCH filter
  refuses a nested group create (400). Rejected: the hook creating the nested group.

- **2026-12-14, autoreview e A (round 23), done in ec6463cf28:** a checkout that
  finds a `complete` Stripe session on the pending row it replaces queues that
  row's sync and refuses 400 "Invalid payload. Pending subscription N is paid and
  being activated: wait for it to finish before changing your subscriptions.";
  it expires and creates nothing. Why queue: Stripe pending rows have no
  reconcile sweep, a lost webhook would leave the row pending for good.
- **2026-12-14, autoreview h A (round 23), done in ec6463cf28:** a pending-row
  insert losing the race on the partial unique index answers 400 "Checkout of
  subscription N is already in progress: pay it, or check out again to replace
  it" (`refuseCheckoutInProgress`). Rejected: "wait for sub N" (N is unpaid,
  waiting never ends). Unit test only: the race can't be played in blackbox.
- **2026-12-14, autoreview 1 A (round 24), done in 652e76ce77 + 561d757dea:** a
  resume meeting a paid Stripe page of the checkout taking its credit answers
  409 `CREDIT_TAKEN_RESUME` "Pending subscription 245 takes the credit of
  subscription 244", queues that row's sync after the rollback, expires nothing,
  makes no provider write. Rejected: C, refusing any resume while a checkout is
  pending (undoes 3 A, blocks the resume 24 h, for good if the webhook is lost).

- **2026-12-14, autoreview-2 Pay (round 25), done in a7a2e5ba98:** the in-page
  Stripe Pay button stays disabled until the card form is ready and while a
  payment runs.
- **2026-12-14, autoreview-2 1 A (round 25), done in c210eb7f25:** a Stripe
  invoice stores `amount_due` (what the card paid), not `total`: `total` counts
  the balance credit the row already received, so price 0.10 with 0.07 of
  balance stored 0.10 and the credit came off twice. Stores 0.03 now.
- **2026-12-14, autoreview-2 2 A (round 25), done in 25aa5f3f83 + 455e6fd5ff +
  5356c0df17:** while no Mollie charge is paid, the period starts at the
  checkout's paid `sequenceType: first` payment (fallback: one interval before
  the next charge; a resume keeps the old start). A Mollie preview whose credit
  pays whole periods returns `due_today_note` "Your credit pays 2 periods, yet
  Mollie charges a first payment today: it sets up the payment mandate Mollie
  needs to take the later payments.", shown in the module's preview dialog.
- **2026-12-14, autoreview-2 3 B (round 25), done in efec0beffd:** after 20 polls
  with the row active but no access, the activation dialog keeps polling,
  "Access granted" stays current, shows "Your payment went through and your
  subscription is active. Access is taking longer than usual: you can close this
  window, it will turn on by itself within a few minutes." and enables Close
  (`isActivationClosable`).
- **2026-12-14, autoreview-2 4 A (round 25), done in d8ad48a9a6:**
  `SUBSCRIPTIONS_EXAMPLES_FAKE_PROVIDERS` next to a live Stripe or Mollie key
  logs the refusal naming the variable and `process.exit(1)` from the endpoint
  register, so the boot exits with or without `EXTENSIONS_MUST_LOAD` (a throw
  there is only logged).

- **2026-12-14, autoreview-2 2 A (round 26), done in 0114da445b, 40ac97e1df:**
  fakes on with `SUBSCRIPTIONS_EXAMPLES_PROVIDERS_PORT` unset → logger.error
  naming both variables, exit 1 before listen.
- **2026-12-14, autoreview-2 3 A (round 26), done in f954f053bf, fa92c9b25b:**
  a Mollie holding's `checkout_paid_at` = one paid `sequenceType: first`
  payment in the bb fake; scenario pins `current_period_start` at it.
- **2026-12-14, autoreview-2 1 A (round 26), done in dfc199760e, 81d57c5e19:**
  the pay-page feature runs in the bb suite on an examples instance, fakes
  on; its 5 reds were seeds/timing/cleanup order, no examples-code bug.

**Why:** reviewers re-raise these; they are settled.
**How to apply:** read before reviewing #758 or proposing credit changes; don't
re-propose a per-group credit filter.
