---
name: reference_directus_bb_copy_statement_counts
description: tests/blackbox/copy-statement-counts.mjs <job-log> [blackbox-root] copies a failed CI run's statement-count tables into the .feature files (PR #781, open 2026-12-01) — don't hand-edit counts or rewrite the script
metadata:
  author: Jean Claveau
  type: reference
---

`node tests/blackbox/copy-statement-counts.mjs <job-log> [blackbox-root]`: for each
scenario failing on `on postgres the requests ran these statements:`, replaces the
`.feature` table with the one the CI run printed.

- Log: `gh api repos/<o>/<r>/actions/jobs/<id>/logs` or `gh run view --log-failed`.
- Names every skipped scenario with its reason; exit 1 when nothing was replaced or the
  log has no FAIL block, exit 2 without arguments.
- No unit test, ignored in `codecov.yaml`; usage in `tests/blackbox/readme.md`.

State 2026-12-01: PR #781 into `v11.10.1-hhh-dev`, checks green, not autoreviewed, not
merged. Until it merges the file exists only on
`v11.10.1-feat/bb-copy-statement-counts`.

**How to apply:** a red statement-count scenario: copy the counts from CI with this,
never compute them.
