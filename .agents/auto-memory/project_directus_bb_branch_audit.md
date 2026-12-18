---
name: project_directus_bb_branch_audit
description: Blackbox branch audit (PR #769) — how to place bb-unit-only / bb-out-of-scope tags; gaps never fail it, a tag on code blackbox fully runs does; a failed-jobs rerun clears it since 115b361467
metadata:
  author: Jean Claveau
  type: project
  repeated_on: [2026-11-27]
---

`tests/blackbox/branch-audit/branch-audit.mjs` (split out of #749 into #769, 2026-11-25);
tag syntax and exit rules are in its header. What the header does not say:

- Tag from coverage, not from guesses: gaps are only reported, while a tag whose code
  blackbox runs in full FAILS ("drop the tag"). Push, read the report (or pull the CI
  blackbox + unit coverage), then tag exactly what is unrun.
- A whole-function tag ends the line holding the body `{` (fnMap `loc` start).
  Re-wrapping a signature to 85 columns moves that `{`: move the tag with it, e.g.
  to `): Promise<UserIdentity> {` (#772 `getIdentity` in 4 drivers, the coverage
  strip step failed, cf7824d925).
- Red unit tests leave no unit coverage artifact, so the branch audit fails too
  (#772, cf5a52e27f): fix the units first, the tags are not at fault.
- Since 115b361467 (2026-12-01) the coverage artifacts carry `-attempt-<run_attempt>`
  and blackbox-pr.yml keeps each shard's latest attempt, so `gh run rerun --failed`
  clears a red audit. Before it, the fixed artifact name let the audit download the
  failed attempt's report (#780 run 46633597456: common digest 216a6eb1 of attempt 1
  read in attempt 2); only a whole-run rerun cleared it. Proven on a real rerun the
  same day (#772 at 2c33c5dfa9, shard 4: audit passed on attempt 2); a push to the
  base never runs the audit, so only a PR rerun can show it.
- Flake (#801 run 49952411472, 2026-12-17): the `common` shard runs a sqlite
  instance; a random `SQLITE_BUSY: database is locked` (4× in
  server-logs/start-default-*.log) runs `translate.ts:42`, tagged
  `bb-out-of-scope: #610`, so the audit fails "Blackbox runs all the tag … drop the
  tag". `rerun --failed` reruns only the audit on the SAME coverage → red again;
  rerun the `Blackbox Tests / common` job (`gh run rerun <run> --job <id>`).
  Find the shard: per-shard `coverage-final.json`, `s` counts of that line.
- `// bb-unit-only:` also needs the api unit tests to run every counter it covers.
- CLI coverage (`dumpCoverageAtExit`): a bb command always runs instrumented with
  `COVERAGE_DIR` set, and `renameSync` runs after the dump read the hit counters, so
  those lines are unit-only.

- Any comment quoting the literal `// bb-out-of-scope:` is read as a tag and fails
  with "names no issue" (a stale docblock did, 61750b5eb6). Reword prose about tags.
- Drift check (e2f9a7cf43): each `OUT_OF_SCOPE_FEATURE_ISSUES` issue needs a tag (named `OUT_OF_SCOPE_FEATURES`
  until 2a0f103fac), a tag
  naming a feature needs its issue, entries stay plain `'<feature>': '#<issue>',` lines.
- A scenario that reaches a tagged line removes the tag, restoring the exact line of
  the base branch, so it leaves the patch (25 removed in d5778b1996).
- Appending a tag adds the upstream line to the diff: the style gate ignores tag-only
  changes (477a0f48d1); codecov/patch and CodeQL still count it
  ([[project_directus_codecov_aggregate_patch_gate]]).

- Moving code into `packages/core-extensions/*` (#782 50 A): the audit scanned only
  `api/src`, so ldap/saml tags read as missing (now scans core-extensions too), and a
  move silently drops every `bb-*` tag (14 `#619` + 2 `#753` re-added). Grep tags old
  vs new after a move.
- A base edit merged into a moved file conflicts modify/delete; "keep deleted" drops
  it silently (38 A ldap test, `#753` tag drop): port it to the new package by hand.

**Why:** #769's first audit run listed 6 unrun lines; tagging the 4 code lines gave 0 gaps.

**How to apply:** adding or sweeping tags. jean asked 2026-11-25 to flag in #769 every
logic branch known as oos (from the dedicated issues, [[feedback_directus_oos_feature_gathered_issue]])
or unit-only, each with its inline comment — check the PR for how far that got.
