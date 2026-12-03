---
name: feedback_directus_examples_module_simulates_user
description: subscriptions-examples module simulates an end user (subscriber), never "the admin", in scenarios, copy and design talk
metadata:
  type: feedback
---

The `subscriptions-examples` module page simulates an end user buying and
managing a subscription. Scenarios, UI copy and design proposals speak of "the
user", never "the admin", even though the preview logs in as admin.

**Why:** jean, 2026-12-03, on the checkout modal design: "'lets the admin'? this is
an example page, the goal is to simulate a user".

**How to apply:** gherkin steps `Given the user paid …`, `When the user lands …`;
copy addresses the subscriber. Related: [[feedback_use_case_gherkin_looks_like_repo_tests]].
