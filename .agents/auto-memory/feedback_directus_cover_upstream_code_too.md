---
name: feedback_directus_cover_upstream_code_too
description: covering pre-existing upstream code is a goal, not low value — the fork targets 95% coverage on the whole project; never skip a test because the line is upstream
metadata:
  type: feedback
---

Covering upstream (pre-existing) code is a goal in this fork. The target is 95%
coverage on the WHOLE project, not only the patch.

**Why:** 2026-11-26, #768 typed env: I sorted codecov's missed lines into
"worth adding" vs "low value — only an env read swapped in untested upstream
code". jean: "plz also cover the low values … also cover upstream code is a goal
as we expect 95% for all the project in the future".

**How to apply:**
- A missed/partial line in a PR's patch gets a unit test even when the logic
  around it is upstream and unchanged; never rank it "low value" for that reason.
- When a PR touches an untested upstream function, propose covering it too.
- Such tests are coverage tests: first-run green is expected, say so; the
  red-then-green rule is for regression tests only.
- Related: [[project_directus_codecov_aggregate_patch_gate]].
