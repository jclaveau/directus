# Blackbox Tests

See https://docs.directus.io/contributing/tests.html#running-blackbox-tests.

## Run Blackbox Tests in Pull Requests

Full blackbox tests run automatically when changes are merged into `main`. To trigger blackbox tests on a pull request,
add the `Run Blackbox` label.

## Copy Statement Counts From a Failed Run

`node tests/blackbox/copy-statement-counts.mjs <job-log>` writes the statement tables a failed run printed into the `.feature` files (job log: `gh api repos/<owner>/<repo>/actions/jobs/<id>/logs`).
