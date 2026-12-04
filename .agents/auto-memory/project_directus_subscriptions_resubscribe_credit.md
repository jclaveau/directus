---
name: project_directus_subscriptions_resubscribe_credit
description: #680 resubscribe-after-cancel design rulings (2026-12-02) — new sub starts at old period end, money credit, period start stored, credit_applied event, Mollie start = charge createdAt
metadata:
  type: project
---

Rulings by jean, 2026-12-02, for resubscribing after a cancel at period end
(today the module refuses: `subscriptions-module.vue:754`):

- New subscription starts at the old one's `current_period_end` (option B).
- Unused time becomes a money **credit**, not a moved start date (fairer when
  price per day differs between plans/periods). A credit above one period's
  price spreads over several periods.
- No credit table, no Directus revisions (the sync writes via knex, so no
  revision exists; `REVISIONS_RETENTION` 90d would drop them anyway).
- Store `current_period_start` next to `current_period_end` on `subscriptions`
  AND `subscription_events` (each event self-contained). Old rows: don't care,
  the feature never landed.
- Credit used = a `subscription_events` row `source: 'credit_applied'` with a new
  decimal `amount` column (append-only).
- Mollie has no period start. Start = the day of the newest subscription
  payment's `createdAt` (its charge date): Mollie reschedules from the latest
  successful payment, and month-end clipping breaks `nextPaymentDate − interval`.
  Probe PR #785 (`probe_mode: schedule`) showed card createdAt/paidAt equal;
  SEPA lag untested: jean 2026-12-02 "createdAt is fine (with a todo waiting
  for the sepa probe)" — code gets a `TODO` naming the probe until it answers.

credit = Σ paid invoices in [start, end] × (end − stopped_at)/(end − start)
       − Σ `credit_applied` amounts

**Why:** settled through a design Q&A; avoid re-deriving.
**How to apply:** open points before code — charge now vs at old period end;
gherkin scenarios; issue vs #680 change (ask). See [[project_directus_issue652_subscriptions_stripe_survey]].

**ECB rates (2026-12-04, #790 folded into #758):** rates live in `subscription_exchange_rates`, synced + swept hourly by the bundle. Event and checkout point at a row by FK (RESTRICT). The sweep keeps a referenced row's WHOLE day: ECB rates are EUR-based, so a USD→GBP conversion reads both currencies' rows of that day. jean ruled "now" over per-row sweep, which would need a second FK for the other currency. A rate older than 5 days gives no credit, with a preview line naming its date. #789's 3.3 backfill dropped: #680 never landed, so no row lacks `current_period_start`.

**Credit time unit (2026-12-04):** `SUBSCRIPTIONS_CREDIT_TIME_UNIT` = `second | minute | hour | day`, default `day`; only WHOLE units gone by since `current_period_start` count as used (the current unit counts as unused, no time zone). jean dropped `month` (on a monthly plan it gives the whole month back every time). Why: per-day is easier for users to understand than a 0.01 € delta from the minutes between two checkouts.
