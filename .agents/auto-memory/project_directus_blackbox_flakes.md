---
name: project_directus_blackbox_flakes
description: known intermittent blackbox flakes in jclaveau/directus CI (m2o.test.ts WebSocket-OPEN timeout) + how to rerun a failed shard — rerun, then root-cause it in a dedicated PR merged first (feedback_directus_flakes_get_dedicated_pr)
metadata:
  author: Jean Claveau
  type: project
---

**⚠️ 2026-07-27: the three flakes below are FIXED. Don't chase them; if one recurs, the fix regressed.**
- **m2o WS flake (#277) → FIXED in #311** (merged `a6b26ff57e`). Real root cause was NOT the 120s ceiling — it was **WebSocket handshake starvation**: the MAX_BATCH_MUTATION tests (the only WS users in `m2o.test.ts`) open a WS conn + GraphQL-WS sub against the shared instance while running in the **6-fork parallel pool** (`vitest.config.ts` maxForks:6); under load the handshake blows its 20s `waitTimeout` (`transport.ts` `defaults`) → OPEN-state reject. testTimeout is 30s, not 120s. Fix: extracted the block to `m2o-max-batch-mutation.test.ts` in the sequential `after` list (WS suites already there) → no concurrent starvation. Adjacent retry-unsafe tracker split to **#312** (open).
- **seed-403 schema-cache race (#308) → FIXED.** `CreateItem` now seeds on the cache server, falls back to `getNoCacheUrl` on a 403 (fresh schema). See [[project_directus_blackbox_seed_mechanics]].
- **no-cache server EADDRINUSE (#309) → FIXED in #310.** Test server ports (was 591xx) sat inside the OS ephemeral range (32768-60999) → outbound socket grabbed a listen port as its source port → bind fail. Moved to 201xx (below the range).

**HISTORICAL (pre-fix) signature** at `common/transport.ts:333` — `WebSocket failed to achieve the OPEN state` / `Timeout._onTimeout` on `m2o.test.ts > … MAX_BATCH_MUTATION > … errors when above limit`. Was misattributed to a "120s vitest ceiling"; the true cause was WS-handshake-under-6-fork-concurrency (see above). A cache/schema/unit change can't touch the transport.
- The test harness's realtime transport times out establishing/serving the connection, unrelated to the
  assertion under test.
- **Non-deterministic** — PR #225 hit it twice running: postgres shard 4 (3 tests) then sqlite3 shard 4 (1
  test), different db/count each time; base branch (hhh-dev) runs were all green. So it's environmental
  (runner load / WS handshake timing), not a code regression. Don't attribute it to your diff — a cache /
  schema / unit change has nothing to do with the WS transport.
- **Reruns RELOCATE it, they don't reliably clear it.** PR #289 hit it on 4 consecutive runs —
  sqlite3 shard 4 (×2 incl. a `--failed` rerun), then postgres shard 4 — a DIFFERENT random shard
  each run, always the same `m2o` WS test, always 1/4282. So don't chase it with reruns (each just
  moves it + burns ~12min of CI). **If it's the ONLY red and the real target passed** (here
  `cache.test.ts` was green on shard 5, both vendors, every run) + unit is green → treat it as
  **non-blocking and merge** (jean: "merge and close"). Confirm the diff's own test file passed on
  its shard rather than re-running. (#292 counter-case: it DID clear on the 2nd `--failed` rerun — run red → rerun 1 red, fewer tests → rerun 2 green. So a couple reruns can clear it; escalate only past ~3.)

**Second flake signature — seed 403 schema/permission-cache race** (distinct from the m2o WS timeout above). `CreateItem` in a test's `beforeAll` fails with **`403 FORBIDDEN` "You don't have permission to access this."** on a collection created moments earlier by `CreateCollections` — the instance's permission-resolved schema cache hasn't propagated the new collection yet, so even the admin token is denied. Cascades to `afterAll` `instance.kill()` on undefined. Seen 2026-07-27 across postgres shards 2/3/5 on cache-unautopurgeable-scope + cache-cancel-write (both #292 tests); the failing shard SHIFTS run-to-run = load/timing race, not a test bug.
- **The true cause was masked** — the old `CreateItem` threw `new Error('Could not create item', response.body)` (mis-passing body as Error's `cause`), logging NO status. Adding `${status} ${JSON.stringify(body)}` to the throw revealed the 403 immediately ([[feedback_verify_repro_before_claiming_deterministic]]: a better error message beats guessing — I'd wrongly assumed pool contention).
- **Fix = retry `CreateItem`** ([[project_directus_pr306_purge_for_mutated_rows]] #308) — but a 4×(200/400/600ms ≈1.2s) window was TOO SHORT; the schema-cache lag outlasts it. Needs more attempts / longer backoff, or a schema-cache-propagation wait after `CreateCollections`. NOT yet proven to clear it.
- **Adding blackbox test FILES aggravates it** — more collections seeded concurrently against the shared default instance = more schema-cache churn. My 2 new files (#306) tipped it onto more shards.

**Rerun mechanics:**
- `gh run rerun <run-id> --failed -R jclaveau/directus` — reruns only the failed jobs, but ONLY after the
  whole run has completed. Mid-run it's blocked with the MISLEADING error `run … cannot be rerun; its
  workflow file may be broken` — that does NOT mean a broken workflow; it means slow shards (shard 5
  ~13-14min) are still `in_progress`. Wait for run `status=completed`. Also: the FIRST call can succeed
  silently (no output) and actually trigger; a 2nd call then says "cannot be rerun" (already rerunning) —
  verify via job `status`, don't assume it failed.
- `gh run rerun --job <job-id>` fails with `cannot be rerun` while sibling shards are still in progress.
- Pushing a new commit is a full rerun (all shards) — usually simpler than waiting to rerun one shard.
- If the SAME flake recurs 3+ times, it's a hot flake — flag it for jean rather than spinning reruns.

**codecov/patch reads red on PARTIAL data.** It's computed per upload; before all blackbox shards finish +
upload, `codecov/patch` can show a premature low % (PR #225 saw 33% → 77% → 100% as app then blackbox then
the added unit test landed). Judge patch only after ALL shards are green and codecov recomputes. See
[[project_directus_codecov_flags]], [[reference_reformatting_inflates_patch_coverage]].

**Contention flakes are broader than one file (2026-08-19).** Three *distinct* tests
each failed once and passed on rerun of the identical commit, each on a different
shard, within a few hours: `common/assets/concurrency.test.ts` (autocannon `-c 100`),
`db/routes/items/no-relation.test.ts` (WebSocket subscription `toMatchObject`), and
`db/routes/collections/crud.test.ts` (`Verify schema action hook run`, expected 13 to
be 14). Different test + different shard + green on rerun = the harness.

`vitest.config.ts` sets `poolOptions.forks.maxForks: 6` and the `common` sequential
list is empty, so up to six files run in parallel against one Directus instance on a
4-core runner. `concurrency.test.ts` fires 100 concurrent connections into that and
fails on a single timeout — filed as **issue #367** (options: sequential list, lower
`-c`, or an error budget; plus log the autocannon result when `hasErrors` flips, since
`timeouts` vs `non2xx` is currently parsed and discarded).

Attribution method that worked: iterate the last ~25 runs of the workflow, read the
same job's conclusion, establish the baseline, THEN rerun the identical commit
([[feedback_ci_attribute_via_base_sha]]).

**2026-08-22 (#388): the seed-403 race now has the fallback on structure too.**
`CreateItem` already retried against `getNoCacheUrl` on a 403; `CreateCollection`,
`CreateCollections` and `CreateField` did not — and `CreateField` is where it kept
failing (`test_slice_index_sliced.parent`, 403 FORBIDDEN, twice on the SAME shard, then
`afterAll` tripping on `instance.kill()` of an undefined instance). All three take the
same fallback now. Note the signature: `getNoCacheUrl(vendor)` takes **only** the vendor,
no `env` arg.

Still true that adding blackbox test FILES aggravates the race — #388 added three
collections and that is why it surfaced there. If it recurs on a branch that adds files,
suspect churn before suspecting the diff.

**Fourth signature, 2026-08-25 (#393):** `collections/crud.test.ts > Verify schema action hook run > postgres` — `expected 13 to be 14`. It counts rows in `tests_extensions_log` keyed `action-verify-schema/test_collections_crud*`, so one async hook write had not landed when the read ran. Cleared on a `--failed` rerun with no code change; observed 1 fail in 5 shard runs on that PR. Not the WS/seed-403/EADDRINUSE ones. Second instance supporting the note above that ADDING blackbox test files aggravates these — #393 added two.

**Fifth signature — two files sharing a seeded collection, one of them subscribed
(2026-08-27).** `no-relation.test.ts` opens a WS subscription on the artists collection
and asserts the create event; `batch-insert.test.ts` imports `collectionArtists` from
`no-relation.seed` and writes `batch-N` rows into it. Both ran in the parallel pool, so
`getMessages(1)` returned the other file's row:
`- "name": "one-artist-…"` / `+ "name": "batch-0-…"`. **Red twice running, so not a load
flake** — reruns will not clear it. Fixed by putting the WRITER in the `after` chain.
When a WS assertion sees a plausible row that is not its own, look for a sibling file
importing the same seed, not at the transport.

**Sixth signature — `app/autoscale-churn.test.ts` instance-count race (2026-09-23,
PR #534 shard 4).** `holds a churning pool at the ceiling instead of releasing it`:
`expected [ 2, 1 ] to deeply equal [ 2 ]` — the assertion records the DISTINCT instance
counts pm2 reports in order, and a transient `1` slipped in while the pool was on its way
back to 2 (supervisor logged `0:online:0%, 1:online:0%` at the moment of the read). 414 of
415 tests in the shard passed; `gh run rerun <run> --failed` cleared it with no code change.
Nothing to do with the diff under test — a scoped-cache/comment-only branch cannot move the
autoscaler.

**Seventh signature — `app/deployment-namespace.test.ts` MONITOR connection
(2026-09-23, PR #534 shard 6).** `beforeAll` calls `redis.monitor()` on the Redis every
suite of the shard shares, so a shard-mate's traffic lands on that connection and ioredis
throws `Error: Command queue state error` with `Last reply: … "publish"
"blackbox-prewarm-load-postgres:bus:logs"`. The suite aborts mid-`beforeAll`, so `afterAll`
then trips on `TypeError: Cannot read properties of undefined (reading 'kill')` at
`instances[vendor]!.kill()` — that second error is the symptom, not the cause. 402 of 405
passed; `gh run rerun <run> --failed` cleared it. The file is old and untouched by the
branch it fails on.

**Eighth signature — an unasserted seed write read back much later (2026-09-23, PR #534
shard 5).** `cache-o2m-and-m2o-same-collection.test.ts:159` failed with `TypeError: Cannot
read properties of null (reading 'body')` on `after.body.data.featured_comment.body`, while
the cache assertion on the same read (MISS) passed. The M2O value is set by a raw supertest
PATCH in `beforeAll` whose status nothing checked, so a seed write that did not land reads
as a cache bug 100 lines away. Cleared on rerun; the seed now carries `.expect(200)`. A raw
`request(...)` in a seed needs `.expect(200)` — the `Create*` helpers already throw on
non-2xx ([[project_directus_blackbox_silent_write_failures]]).
**Sixth signature — two suites claiming the same migration version on the shared
vendor DB (2026-09-08, PR #456).** `migration-transaction.test.ts` applies
`20990101A` and only removes it in its own `afterAll`; `health-outstanding-migrations
.test.ts` staged a file with that exact same version and expected it outstanding. A
shard that packs them side by side boots the health instance against a DB that already
recorded the migration it was meant to be missing — all three assertions failed, not
partially, because the watch reads clean and health never even holds. Latent until a
`shard-files.ts` repack happened to place them together. Fix: pick a version number
nobody else claims (`20991231A`) and leave a comment on the file naming the collision,
so the next person picking a number reads it first. General lesson: a fabricated
migration version string is effectively global state on the shared vendor DB, same
class as a collection name — check for existing users before picking one.

**Eighth signature — twice-red is not a flake (2026-09-15, PR #494's shard 7).**
`autoscale-mcp-levers.test.ts` failed identically on a run AND its `--failed`
rerun (0/2) — the tell that ended the "flake, rerun it" reflex and started a
root-cause hunt instead. Real bug: an ioredis subscribe-during-connect race
silently and permanently drops a bus subscription; PR #492 reordered boot-time
imports just enough to land a subscribe inside the ~1-2ms losing window. Full
mechanism, probe, and fix in
[[project_directus_bus_subscribe_race_pr497]]. General rule this confirms:
**2+ identical reruns red on the SAME arms ⇒ stop rerunning, diagnose** — a
single red-then-green is the load-flake shape documented above, a red-then-red
on the same test is not.

**Seventh signature — `autoscale-config-source` hold arm, still unretired (PR #456).**
3 failures in 5 runs (`:76`, `:115`, `:121`), shape always `[1, 2]` (pool grew when the
arm expected it to hold). Two theories tested and refuted: boot-CPU-is-cumulative
(raised warm-up 2→8, failed again) and runner-CPU-contention (saturated all 8 local
cores, didn't reproduce either way). Stopped guessing a third time and instrumented the
assertion with `{sizes, decisions, restarts}` instead — passed twice after that, so no
data was captured, and it is NOT to be called retired on green streaks alone. See
[[project_directus_pr456_open_items]] for what each shape of a future recurrence would
mean.

**Ninth signature — a spawned instance on its own namespace misses schema changes
(2026-09-29, PR #572).** `cache-content-version` got `POST /users 500` with PG `42P01
relation "users_me_nested_student" does not exist`. `users/cache-nested-relation-tags`
adds an o2m alias to `directus_users` and drops it in `afterAll`; since #503 the bus
follows `CACHE_NAMESPACE`, so an instance on another namespace never hears
`schemaChanged` and keeps the dead alias. Fix: the file that mutates a SYSTEM
collection goes in the serial `after` list. Any spawned instance is exposed, so
suspect this whenever a 500 names a table another file owns. The spawned instance's
log is only visible because content-version now saves it under `TEST_SAVE_LOGS`.

**Same day, still open:** `cache-audit-under-pressure` got 200 where a 503 was
expected (limiter sampled at 1000ms, timing-decided precondition), filed as **#580**;
`graphql-ip-gated-read` got `Cannot query field "ip_gated"` (a validation error, not
the expected permission refusal), 1 occurrence, not filed.

**2026-10-09: `graphql-ip-gated-read` root-caused, fixed on PR #602 (merged 2026-10-09 as 68832078de).** A sibling file's write (any collection/field/relation/user/role/policy/permission/access write → `clearSystemCache` → `schemaChanged`) empties the per-user GraphQL schema cache between the given-step read (cached under `scope_type_role_user`, no IP in key) and the outside-range read, which then builds a schema without `ip_gated`. Over websocket graphql-ws 6.2 throws the validation error from `iterate().next()`, so a result-checking retry never sees it (why #590's retry missed it). Fix = file moved to the serial `after` list in `tests/blackbox/setup/sequential-tests.ts`, retry removed; CodeRabbit's "restore the retry" declined in-thread. Proof is only the green CI run (never reproduced). Open product question for jean: schema content depends on request IP (`fetchAllowedFieldMap` honours `ip_access`) but the cache key has none.
Also in #602: app `autoscale-panel.vue.test.ts` countdown flake = test read `ceil((until-Date.now())/1000)` on the real clock; fixed with `vi.useFakeTimers({toFake:['Date']})` (flushPromises needs real timers). The `s%` in `.text()` is the two v-input suffixes, not a component bug. See [[feedback_directus_flakes_get_dedicated_pr]].

## #602 review findings + MONITOR-noise flake (2026-10-09)

- A bb file moved into the serial `after` list needs a `DURATION_HINTS_MS` entry in `tests/blackbox/setup/shard-files.ts`; without one the planner reads source bytes as ms (8197 B → 8.2 s vs 2.9 s real) and inflates that shard's serial floor.
- `vi.useFakeTimers({ toFake: ['Date'] })` freezes `Date` only: a component interval that disarms on `Date.now() >= deadline` then NEVER disarms (leaks until worker exit). Unmount the panel in `afterEach` (CodeRabbit caught it; fixed 815a7e5fbd).
- `cache-purge-redis-commands.test.ts` "same commands whatever other values are cached": expected 15 got 18. Extra is always `get`×4, `set`×4, `publish`×4, no key, un-namespaced (4 occurrences across runs) = periodic burst from another client seen by the MONITOR capture. Suspect: metrics redis check (`metrics-<id>`) or process reporting. jean ruled: fix it inside #602 (the flakes-gathering PR).

## #602 flake survey + root causes (2026-10-09, 1249 Check runs since 09-18)

Ranked (failed jobs): graphql-ip-gated-read 37 (fixed #602), autoscale-churn 25 (pool released 2→1; hyp: crash→restart gap > `WARMUP_SECONDS` 5), cache-audit-under-pressure 19 (`expected 200 to be 503`, limiter sampling window; #580), cache-audit cron-run-missing 16 (last 09-30), fingerprint-index-race 16, cache-purge-redis-commands 8 (fixed #602), 42703 seed race 10 (last 10-01, #590), websocket "Hook timed out" 9, setnull-delete 6, retry-timer 6, db-connection-priority 4. Exclude from any survey: `ci-dialect-*` (deterministic maria/sqlite red), `v11.10.1-scratch/*` revert-proof branches (their red is intended), branch-local diff reds.

- **`cache-purge-fingerprint-index-race` = TEST bug, not stale cache.** Decoys sat in the same Redis set as the held reads; the purge SSCANs it and a member added mid-pass survives only if the cursor already passed its hash slot (random per Redis process) → ~5% of tests had 0 survivors → "aim missed" guard. The `HIT×5` failures all came from scratch revert-proof branches. Fix: plant decoys in the BARE collection set (`scopedCacheRowIndexKeys` reads bare + slot sets in parallel; the held set is empty and read whole on page 1). Commit `be95ff8418`.
- **`cache-declared-pin` Background `reading 'filter'` = PRODUCT bug in `@directus/schema` postgres.ts.** `columnInfo()` (no table) constraints query calls `pg_get_serial_sequence(att.attrelid::regclass::text, …)`: rows come from the statement snapshot, the regclass lookup from the CURRENT catalog, so a sibling's `DROP TABLE` mid-statement yields `relation "<oid>" does not exist` (42P01) → `/fields` 500 → unchecked `.data.filter`. Only the first (cold) `/fields` per instance is exposed (CACHE_SCHEMA). Fix: replace with an `EXISTS` over `pg_depend`/`pg_class relkind 'S'`; stress 166/602 reads failed → 0/510. Not caused by #602 (admin path never reads the permissions cache).
- **Test-only fixes need a red proof, and bb runs only on PR events**: push a scratch commit to the PR that re-breaks the product, watch it go red, then force-push it away. A deterministic proof (REPEATABLE READ snapshot + drop from a second connection) beats timing.
- **Unchecked status hides the real error**: bb helpers reading `.body.data` must assert `statusCode` with the body as message (`expect(res.statusCode, JSON.stringify(res.body)).toBe(200)`).

## #602 flakes B + E, red-proof results (2026-10-09, later)

- **`cache-audit-under-pressure` `expected 200 to be 503` = TEST bug (not the sampling clock).** `packages/pressure/src/monitor.ts` compares the mean of a 10ms event-loop-delay histogram against `MAX_EVENT_LOOP_DELAY=100`. A 300ms stall = one sample ~300, each free 10ms = one sample ~10. Serial priming (`for … await read`) leaves a full round trip between stalls; simulated mean: gap 30ms → 110-123 (sheds), 40ms → 92 (no shed), identical at every sampling offset. So idle gap > ~35ms on a loaded runner defeats the precondition. Fix: send the 8 primes with `Promise.all` so stalls queue back to back. Deterministic red: the stall hook awaits `setTimeout(60)` before `Atomics.wait` (extension `tests/blackbox/extensions/cache-audit-stall/index.mjs`). Supersedes the "#580 sampling window" theory.
- **Same file, `scanned 8 / fresh 8` mismatch** = unfiltered `POST /utils/cache/audit` from another `CACHE_NAMESPACE` retiring the shared descriptor rows (`retireCacheAuditQueue`, `api/src/cache-events.ts`); already fixed by `dead96ffa7`. Check `git merge-base --is-ancestor` of the failing job sha before diagnosing. Design weakness left for jean: DB-wide queue retired by a per-namespace view (needs a namespace column on descriptors).
- **`autoscale-churn` (A)**: `sizesOver` is fooled by pm2 listing a crashed worker as `stopped` until `restart_delay` fires; assert on `decisionAfter` (every release logs `N -> M workers:` first) plus an `autoscaler running;` liveness guard. `autoscale-config-source` still uses `sizesOver` (:134, :218), possibly same dip.
- **Cache-audit schedule (E)**: test read the run's results before the scheduled run finished; wait for its own finished row, always clear the rule in cleanup.
- **Red-proof result (run 37902165057)**: all five targets went red for the predicted reason (A real `2 -> 1`, B 200≠503, C under scratch `del`, D without the schema fix, E both schedule tests). Scratch commit's collateral reds (unit api cache) come from the mutation itself. Backup branch kept as `flakes-scratch-bk`.
- **Still open**: B's fix timed out at 60s in one shard on the fix head (66a1aa544c); pool-deadlock guess weak (reads don't run in a transaction). Method chosen: scratch instrumentation commit capturing the spawned instance's output + per-phase timestamps, not more guessing. Unexplained B jobs: 109140970115 (`scanned 0` ×30 with dead96ffa7 present), 111185358859 (`MISS`≠`HIT` :150), 112815617871 (60s).
- Tooling: zsh does not word-split a `$C` alias var (use a function or spell it out).

## #603 flakes round 2 (2026-10-09)

- **"Hook timed out in 600000ms" on the `after` files = gate deadlock, PROVEN.** Completion to `tests_flow_completed` was posted from `setup/sequential-gate.ts` `afterAll`; vitest 4.1.11 runs NO hook (setup-file hooks included) for a fully-skipped file or a file that fails to load → that file never reports → every `after` file waits 600 s. Causes seen: db-connection-priority fully skipped on sqlite3/maria (22 jobs), collect failure on a branch (12, the wall of timeouts hides the real error), one 605 s middle file. Red test `tests/common/harness/sequential-gate-completion.feature` (spawns vitest on 3 fixtures vs a fake completion server), job 113763133609. Fix `abf46f5f73`: `setup/completion-reporter.ts` `onTestModuleEnd` (main process, every module) posts it; `afterAll` gone. When a timeout wall appears now, look for the file that skipped/failed to collect.
- **`cache-purge-retry-timer` `expected [ { id } ] to deeply equal []` = test race.** Drain (`api/src/scoped-cache/purge.ts` ~1326) purges then deletes the pending record in a separate statement, so a read sees the MISS first. Deterministic red: second connection `FOR UPDATE` on the record rows, commit 3 s after the MISS (job 113766478523). Fix `084f862f53`: poll the record.
- **`setnull-delete`**: fixed by `ab479b4ffc` before #603, no longer open.
- **db-connection-priority (4 jobs, old branches)**: A `expected 200 to be 429` probably cold-connect (pre-warm pool + poll `numUsed()` instead of `setTimeout 400` in `extensions/db-connection-probe/index.mjs`), INFERRED; B `expected 500 to be 429` = "Connection terminated unexpectedly" has no code → not matched by `getPoolExhaustedError` (`api/src/database/errors/dialects/postgres.ts`), product gap, mechanism a GUESS (needs pgbouncer verbose logging).
- `cache-audit-under-pressure` `expected 200 to be 503` recurred AFTER #602's Promise.all fix (job 113766478459, 4164 ms) → investigated in #603.
- **under-pressure `200≠503` root cause (red job 113779593760, fix `1de283cf4a`, 8 shards green)**: `packages/pressure/src/monitor.ts` reads `histogram.mean` once per tick, sample-count weighted. 8 concurrent `await setTimeout(60)` + `Atomics.wait(300)` stalls run in ONE timers phase → one ~2400 ms sample, diluted by idle samples to <100 → ping 200. Fix: chain each stall on its own `setTimeout(0)` turn (drop `IDLE_GAP_MS`); red = barrier releases the 8 together after a 1100 ms phase-pinning stall + 600 ms idle; hook gets the read count via the flag (`together:N`), no copied const. Upstream side finding, unfixed: `eventLoopUtilization()` called without arg = cumulative, ceiling never trips. Proved in a standalone sim of the monitor BEFORE pushing the red.
- **`api/src/utils/stall.test.ts` flake (`0≠1`, then `2≠1`)**: `vi.useFakeTimers()` with no `toFake` also fakes `performance` (vitest 4.1.11) → `vi.spyOn(performance,'now')` mocks the fake while `stall()` reads real `node:perf_hooks`; outcome depends on worker uptime R (<100 ms = CI pattern, ≥1100 ms = other failure). NOT a cross-file leak (pool forks, isolate). Red `28481d36d1` busy-waits `beforeAll` past 1100 ms; fix `e96dda8ab6` `toFake: ['setTimeout','clearTimeout']`.
- **#603 deep-review findings (fixed in the loop)**: completion-reporter retry can double-post after a 10 s axios timeout on a POST the server saved (gate counts rows, `test_file_path` not unique) → look the row up before retrying; `FOR UPDATE` hold in retry-timer stalls other instances' retries (pending-purge list not namespaced) → hold 3 s→500 ms; `finally{commit()}` must not mask the assertion error; restore the `performance.now` spy.
- Method that worked: read-only subagents mine logs, then I re-verify the claimed mechanism (sim / grep vitest dist) before building the red.

## query-audit-header "two requests at once" — TEST race (2026-11-05)

- `query-audit-header.test.ts` "each reports the same entries both times": `rows: 7` expected vs `rows: 8` on the `audit_articles` GET. The scenario fires its POST (inserts a row) and GET together; the GET sees the new row or not depending on commit order. Not caused by the PR (seen on #679, which only touches `directus_access` + list-m2m). Rerun `--failed` once, until PR #692 lands: its GET filters out the POST's title. Recurred 2026-11-06 on #679 `7dd1b748ad`, shard 1, same `rows: 7` vs `8`.

## `common/assets/concurrency.test.ts` is hot (2026-11-07, #367 still open)
Failed the `Blackbox Tests / common` job in 6 of 58 latest PR runs, and was the failing test in all 6, across 3 branches. On #680 `bc21b3cac0` it went green, then red, then red on `--failed`, so red-then-red does NOT clear it of being this flake: survey the job first. Whether it was `timeouts` or `non2xx` is unknown, the test still discards the result.

## Statement-count tables on shard 1 (2026-11-06, unattributed)
Run 42220902802 (throwaway off #680): `update-batch-guards` (4) and `singular-write-users-invite` (2) went red on "on postgres the requests ran these statements:", with extra `directus_access` / `directus_sessions` rows. Same code path green on run 42222151629 and its neighbours, so not the PR; cause not investigated.

## `cache-index-set-expiry` TTL read -2 (2026-11-07, 1 occurrence)
#680 `ed6bcad6d6` (comments + subscriptions fake only), run 42416453877, postgres shard 3: `cache-index-set-expiry.test.ts:123` `expected -2 to be greater than 100` on `redisClient.ttl(slotIndexKey)` right after a `MISS`. `-2` = key absent at read time (a shard-mate's purge or flush between the fill and the read is the likely shape, not checked). Green on the `--failed` rerun. Not filed.

## `cache-graphql-request-state` MISS where HIT expected (2 occurrences, root cause unproven)
Run 37846335608 (2026-10-08, shard 8, slot "one") and run 42213640914 (2026-11-06, #692 red-proof, shard 5, slot "two"): `expected 'MISS' to be 'HIT'` on the repeat read of "this read is cached:". Scan of 554 failed bb job logs since 2026-09-27 found no other. Same shape in another file: run 43215846015 (2026-11-12, #680 `1b917d5dbb`, shard 3), `cache-aggregate-field-case.test.ts` "a sum filtered on one link follows the other links its rule reads": `x-cache-status` MISS for HIT. Two cache files with one signature points to the shared cache fill path, not to either test. Not a stale read: a MISS is served from the DB; the paths that end in it skip the fill (`respond.ts` ~231-249), swallow a failed SET (warn at ~458), or evict after the fill on a moved purge counter (~313-330, `fill-guard.ts`). Which one fired is unknown: the spawned instance's stdout/stderr are discarded. Next step if it recurs: pipe the instance output + `LOG_LEVEL=debug` in that test file. A HIT where MISS is expected would be the stale direction: HIGH.

## fk-no-key + fingerprint calibration (2026-10-31, PR from `v11.10.1-fix/fk-no-key-and-fingerprint-flakes`)

- **`cache-m2o-through-fk-no-key` 3/3 red (tags undefined ×2, `HIT`≠`MISS` :206) = PORT COLLISION, not stale cache.** Its boot and `cache-entry-envelope`'s share port 45195 in `boots.jsonl`; envelope's env has no tags header and no scoped purge → every symptom. Fix: [[reference_directus_blackbox_port_slices]]. A whole file red with an undefined dev header is the tell.
- **`cache-purge-fingerprint-index-race` `expected 742 to be greater than 900`** = the pass costs 6-26 µs/decoy across runners; 120k decoys gave 742-3095 ms. Raised to 360k (≥2.2 s at the fastest rate). Guard unchanged. First green (run 41246413805): purge 5221-8374 ms, file 45.6 s (hint 19_000 → 46_000).
- **Red proof, PR #656:** scratch commit spawning a foreign instance (envelope-like env) on fk-no-key's port reproduced all 3 failures exactly (run 41245632960, job 124668408758); force-pushed away. The decoy count has no deterministic red: runner speed cannot be forced.

## 2026-10-31 (#655 shard 3): two flakes, dedicated fix PR asked by jean
- `cache-purge-fingerprint-index-race` `expected 742 to be greater than 900` recurred AFTER be95ff8418 (purge shorter than the 900 ms floor; the test's own comment says raise `decoyMemberCount`).
- `cache-m2o-through-fk-no-key.test.ts:206` `expected 'HIT' to be 'MISS'` after a write (shard-3 rerun; the first run passed). Root cause undecided: test race vs real stale cache (HIGH if product). #655 touches no cache code.
- The rerun relocated the failure to the second test; a push replaces a second rerun. jean: "fix both flakes in a dedicated pr".

## 2026-11-03 (#673 shard 1): invite statement-count flake
- `singular-write-users-invite` expected 1 insert each into `directus_activity` / `directus_revisions` on request 3, saw 3. #673 touches neither the users service nor that test; not in the list above. Treated as flake, `gh run rerun --failed` unasked. If the rerun is red the same way (2+ identical), stop rerunning and diagnose (see the twice-red rule above).

## 2026-11-05 to 2026-11-08 (#678 onward): schedule-hook count, assets/concurrency, statement-count tables
- `flows/schedule-hook` `expected 4 to be 5` (4 scheduled hook fires, 5 expected) failed together with `assets/concurrency` on a tree identical to a run that passed `common`; one `--failed` rerun cleared both. Timing flake by assertion shape only, never root-caused. Second sighting after #427 (see [[project_directus_pr427_accepted_exceptions]]): a third means diagnose.
- `common/assets/concurrency` again on #682, 2026-11-06: failed on d7e09ce793, 991859ae37 and e0cbb9cb55, passed on 170b475809 and ee7f4578c9 with no change to its path: still the known flake.
- `common/assets/concurrency` on #691, 2026-11-07: sqlite3, `hasErrors` line 71, failed twice on 8835a49d15 (run then `--failed` rerun), no assets path in the diff. #683 also failed it twice on 8b51d69f0f: one rerun no longer clears it reliably, the second did on #691 (merged a24c774465), see #367.
- `singular-write-flows` "an operation is moved one by one and in batches" on #686, 2026-11-07: request 1 (first PATCH) ran 3 selects on `directus_operations`, 2 expected, on 68f48ac8d2; one `--failed` rerun passed with no change. Timing by that alone, cause not found. A statement-count table can flake: rerun once before blaming the diff; a second sighting means diagnose.
- Same test on #686 `28bf2f874c`, 2026-11-07: run and its `--failed` rerun both red (request 1: 3 selects vs 2; rerun also request 3: 4 vs 3), while `fe59a525d0` with the same `api/src` passed. The extra `directus_operations` select comes without an extra `directus_flows` one, so it is not a whole `FlowManager` reload (that reads both). Cause not found; the PR does change `applyUpdateGroup`, so a higher rate is not ruled out.
- Same test on #686 `89ce294631`, 2026-11-08 (postgres shard 5): request 3 (PATCH by query) 4 selects on `directus_operations` vs 3, `directus_flows` unchanged; `9d5f3e9b55` passed it one push before. Third sighting, still undiagnosed.
- `cache-collection-index-keys` "a set whose name was lost is named again by the next fill into it" (postgres) on #686 MUTATION `74f34849db`, 2026-11-08: `- 0` `+ 1`. That mutation only reverted nested M2O order and updateByQuery's key read; the same test passed on `89ce294631`. First sighting, not rerun (the mutation was reverted).
- Same test failed twice on one sha, #683 `8b51d69f0f`, 2026-11-06: first run and its one `--failed` rerun, while 6 sibling PRs at the same base went green. #683 only touches `api/src/cli` migrate code. One rerun does not always clear it (#367).
- `update-batch-guards` "A batch update of a system collection is checked as a single update is" on #683, 2026-11-07: shard 5, step `on postgres the requests ran these statements:`, on 3000de077e (test files added on top of a CLI-only diff); passed on the next head a43f19bd30, no related change between them. Timing by that alone, cause not found.
- `update-batch-guards` statement counts again on #688, 2026-11-07: shard 5 of run 42373060402 on 8490df26b7 (a tests-only head on aggregate code); passed on the next head 76a3ef9f44. Same step as the #683 line above; cause still not found.
- `update-batch-guards` statement counts a third time on #686, 2026-11-07: shard 5 of run 42413476694 on 1df073d3a8 (4 scenarios, request 1 read `directus_users` in more rows than the one expected); its one `--failed` rerun passed. Same step as the two lines above.
- #686 MUTATION `2d2badf7c2`, 2026-11-08, postgres shard 5: `singular-write-flows` (request 1: 3 selects on `directus_operations` vs 2) and `update-batch-guards` (4 scenarios, a refused batch saw `directus_activity`/`directus_revisions` inserts) red together; the mutant touched no system-collection path. Fourth `update-batch-guards` sighting: past the third-means-diagnose bar.
- DIAGNOSED 2026-11-08 (`update-batch-guards` + `singular-write-flows`, both shard 5, not #686's code): `event-flow-runs.seed.ts` (seeded by `seed-database` at shard start, same shard) writes 10 event flows `status: 'active'`. Blackbox has no Redis, so the bus is local: a flow write reloads only the server it reaches, and a server loads every active flow at boot. (1) `update-batch-guards` boots its audited instance in the parallel middle; if that lands before `event-flow-runs`' afterAll deletes the users flows 0f06/0f07 (seen: the two files finished 1 s apart), the instance holds the `items.update` filter+action flows for good, and each `/users` PATCH adds 1 activity + 1 revision per flow run (received +1, +2, +2, +4 = filter per row + action). (2) flows 01-05/08-10 are never deactivated; `FlowManager.reload()` is fire-and-forget (`publish` on the bus, JobQueue), its `flows` read lands before the audit closes at writeHead, its nested `operations` read (run only when an active flow exists, run-ast.ts:100) sometimes too: +1 `directus_operations` select. Fix proposed to jean: seed the flows inactive, deactivate all 10 in afterAll, run `event-flow-runs` sequentially.
- `common/assets/concurrency` on #686 `b3a28e8c76` (tests-only), 2026-11-08: sqlite3, `expected true to be false`; the next push passed it.
- `common/assets/concurrency` on #683, 2026-11-07: sqlite3, a43f19bd30, one `--failed` rerun cleared it (merged 05eeca0e73).

## 2026-11-06 (#688 shard 1): query-audit-header rows
- Fixed by #692, merged as `21de5319ac` on 2026-11-07: the GET filters out the POST's title, so commit order no longer changes `rows`. A branch without that merge can still hit it.
- `database/query-audit-header` "two requests at once each report", step `each reports the same entries both times`: `rows` 8 instead of 7 on the `audit_articles` read; PR touches nothing under `tests/db/database`; one `--failed` rerun cleared it (run 42126620315). Seen once.
## fingerprint-index-race HIT×5→MISS×5 = the hourly reap tick (2026-11-04, PR #674)

- **`cache-purge-fingerprint-index-race` `expected [MISS×5] to deeply equal [HIT×5]` (the `filled` check) = TEST race, not stale cache.** Its instances ran the default `CACHE_SCOPED_INDEX_REAP_SCHEDULE` `0 * * * *`. A tick inside the purge walks the 360k bare-set decoys (none names an entry) and `scopedCacheIndexReapScript` bumps `scoped-cache-epoch:<collection>` for every chunk → each held read's fill guard sees the counter moved → declines to cache → MISS. Nothing stale served. Tell: purge started at 12:59:59.99, and `counter moved after` was 67 ms instead of ~200 ms (the reap moved it, not the write).
- **Fix:** `CACHE_SCOPED_INDEX_REAP_SCHEDULE = '0 0 1 1 *'` in the test env, like the other reap-sensitive bb files. **Any bb file that spawns a scoped-cache instance and checks HIT after a fill should pin the schedule off**; the 360k decoys made the pass 8-10 s, so crossing an hour went from negligible to ~0.5%/run.
- **Deterministic red:** schedule `* * * * * *` → both fill tests MISS×5 (run 41837755574, job 126601122705, `counter moved after 19ms`).
- **Survey (Check runs 10-09→11-04, 217 failed bb jobs, 8 hits):** 1 revert-proof branch (intended), 6 `expected <900 to be greater than 900` calibration (all before #656's 360k), 1 this one — the only HIT×5 failure, and the only one since #656.

**Eighth signature recurred WITH the `.expect(200)` seed (2026-09-25, PR #534 head
`202648d510`, postgres shard 2, run 36181738808).** Same `featured_comment` null at
`:162`, MISS assertion passing; cleared on `--failed` rerun. The seed PATCH now asserts
200, so "the seed write did not land" is REFUTED as the cause — something between the
seed and the post-write read leaves the M2O null (the two earlier reads' bodies are not
asserted). **Cause (inferred from code, fixed in #545, merged e2c81425f3):** the seed
PATCH hit the cache server, whose schema can predate `CreateFieldM2O`; `updateMany`
keeps only `Object.keys(schema…fields)` (`pick(payload, fields)`), so an unknown field is
DROPPED with a 200. Seed now goes through `getNoCacheUrl(vendor)` and asserts the value
came back; the first read asserts it before the write. General rule: a raw seed write
of a JUST-CREATED field must go to the no-cache instance AND assert the echoed value —
`.expect(200)` proves nothing on a stale schema.

**`cache-audit-under-pressure` settle flake — ROOT CAUSE FOUND 2026-09-26 (dead96ffa7):**
failed at test.ts:168 in the SETTLE loop (`scanned` 4, 0, 0, 0 after 30 x 500 ms) 4x on
PR #534. NOT drain lag: `cache-entry-envelope.test.ts` ran beside it in the parallel
middle of postgres shard 8 on all four failing runs (windows overlap: job 108289531916
under-pressure 23:40:45-23:41:37, envelope 23:40:57-23:41:45), and POSTed `/utils/cache/audit` with NO collection from its own
`CACHE_NAMESPACE`. The descriptor table is the shard's; `auditCache` retires
(`gone_at`) every descriptor whose entry `cache.hasMany` in ITS namespace does not
hold → under-pressure's 8 warmed rows retired; only a fill clears `gone_at`, its
entries are HITs → `scanned 0` forever (4 = the half that drained after the foreign
run). Shard reshuffle by the new composite suites put the two together. Fix = the
envelope suite sends `{ collection: COLLECTION }` on both its audit calls. Rule: a
blackbox audit outside the serialised audit chain MUST be collection-bound (the
"two namespaces on one DB UNSUPPORTED" design, see
[[project_directus_issue498_cache_audit]]); a flake of `scanned` below warmed →
grep the shard for another unfiltered `/utils/cache/audit` first. The Acceptance latency check
failed once (watch only).

**Shard-reshuffle race: `graphql-ip-gated-read` (#578, 2026-09-30).** Websocket
read fails `Cannot query field "ip_gated" on type "Query"` when a system-cache
flush (`/utils/cache/clear`, or ANY collection-creating suite → `schemaChanged`
→ empties the GraphQL schema cache) lands between the HTTP read from 10.10.10.1
and the websocket read from 10.10.10.2. The schema cache key
(`${scope}_${type}_${role}_${user}`, schema/index.ts:72) has no IP but the
fields do, so the rebuilt schema as the outside IP lacks the field. Not caused
by the PR: it went green→red only because new files moved it into a shard
beside `cache-read-inflight-system-flush`. Moving files is no fix. Fixes:
accept `/permission|Cannot query field/` (as the subscription step does, #554)
or retry from the allowed IP. Awaiting jean's pick; not edited.

**`sso-login.test.ts` group-role 403 (2026-11-29, #772 `72a2a8476a`, shard 8, 1
occurrence):** two group-role scenarios got 403 where 200 was expected; green on the
previous head and on one `--failed` rerun. Root cause not looked for; the PR rewrites
SSO login, so a second sighting means diagnose, not rerun.
Second shape, reported by the #772 build agent 2026-11-30: `sso-login.feature` "two
mapped groups" request 1 has answered both access 2 + roles 1 and access 1 + no roles;
the long-standing pin (2 + 1) was restored. Same file, group roles: diagnose if red.

**Bb harness traps:** scenarios match steps to definitions BY POSITION, so a
scenario that reorders steps must not share definitions with one that doesn't
(first unmatched step fails the file, and later files time out at 10 min as
knock-on); `expect.poll` refuses to run in `beforeAll` → use `vi.waitFor`.
