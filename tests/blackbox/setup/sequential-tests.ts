export type BlackboxProject = 'db' | 'common' | 'gmail';

// Tests will run sequentially according to this list
export const sequentialTestsList: Record<
	BlackboxProject,
	SequentialTestsList
> = {
	common: {
		before: ['/common/common.test.ts'],
		firstShardOnly: [],
		after: [
			// Fires 100 concurrent connections at one instance and fails on a
			// single timeout, broken connection or non-2xx: left in the parallel
			// pool, the files beside it on a 4-core runner starve it into one
			// (#367).
			'/tests/common/assets/concurrency.test.ts',
		],
		// If specified, only run these tests sequentially
		only: [
			// '/common/common.test.ts',
		],
	},
	db: {
		before: [
			'/tests/db/seed-database.test.ts',
			'/common/common.test.ts',
			'/tests/db/routes/schema/schema.test.ts',
			'/tests/db/routes/collections/crud.test.ts',
			'/tests/db/routes/fields/change-fields.test.ts',
			'/tests/db/routes/fields/crud.test.ts',
		],
		// `before` files nothing else reads from: they run on the first shard
		// alone, where they keep their place in the chain. `schema` applies an
		// empty snapshot and restores it, so no file may run beside it.
		firstShardOnly: [
			'/tests/db/routes/schema/schema.test.ts',
			'/tests/db/routes/collections/crud.test.ts',
			'/tests/db/routes/fields/change-fields.test.ts',
			'/tests/db/routes/fields/crud.test.ts',
		],
		after: [
			// A chain: america reads back the rows timezone inserted, asia reads back
			// both. They run in one shard, in this order.
			[
				'/tests/db/schema/timezone/timezone.test.ts',
				'/tests/db/schema/timezone/timezone-changed-node-tz-america.test.ts',
				'/tests/db/schema/timezone/timezone-changed-node-tz-asia.test.ts',
			],
			// The suites below spawn their own Directus and came here one at a
			// time, each after a race it lost in the parallel middle:
			// `cache-takeover-scope` applied a unique constraint before its own
			// junction columns existed (postgres 42703) while two siblings were
			// spawning servers on the same runner.
			//
			// They are not every spawner, and the list does not aim to be. 106 of
			// the 160 db files boot an instance, so a file absent here is the norm
			// rather than an oversight — and a slot here buys less than it looks:
			// `cache-audit` and `autoscale-churn` have each failed once from inside
			// this chain, where the only company they had was the shard's own
			// serial order. Serialising a file costs its whole runtime, so move one
			// here on evidence that it raced, not on the fact that it spawns.
			'/tests/db/routes/items/cache-cancel-write.test.ts',
			'/tests/db/routes/items/cache-delete-scope.test.ts',
			'/tests/db/routes/items/cache-m2o-parent-key-pin.test.ts',
			'/tests/db/routes/items/cache-m2o-parent-pin-staleness.test.ts',
			'/tests/db/routes/items/cache-nested-write.test.ts',
			'/tests/db/routes/items/cache-poisoning-read.test.ts',
			'/tests/db/routes/items/cache-poisoning-write.test.ts',
			'/tests/db/routes/items/cache-primary-key-scope.test.ts',
			'/tests/db/routes/items/cache-purge-recovery.test.ts',
			// A chain: both create and drop the two collections the cache-raw-purge
			// extension names, so they run in one shard, one after the other.
			[
				'/tests/db/routes/items/cache-raw-purge.test.ts',
				'/tests/db/routes/items/cache-primary-key-home-pin.test.ts',
			],
			'/tests/db/routes/items/cache-raw-purge-relational.test.ts',
			'/tests/db/routes/items/cache-read-scope.test.ts',
			'/tests/db/routes/items/cache-read-inflight-purge.test.ts',
			// Spawns an instance and builds a relation on a collection it has just
			// created. Left in the parallel middle that create-then-relate gap is
			// wide enough to lose: under a shard that packed it beside heavier
			// company it read back `Collection "..." doesn't exist` from its own
			// seed. Sixteen of its siblings already run here for the same reason.
			'/tests/db/routes/items/cache-slice-index.test.ts',
			'/tests/db/routes/items/cache-takeover-scope.test.ts',
			'/tests/db/routes/items/cache-unautopurgeable-scope.test.ts',
			'/tests/db/routes/items/cache-update-scope.test.ts',
			'/tests/db/routes/items/redis-outage-survival.test.ts',
			// The three audit suites share one settings singleton: a schedule one
			// of them writes reaches every node on the bus, the others' included,
			// so a `0 3 * * *` landing mid-wait would starve a sibling's per-second
			// cron witness.
			'/tests/db/routes/items/cache-audit.test.ts',
			'/tests/db/app/cache-audit-cli.test.ts',
			'/tests/db/app/cache-audit-mcp.test.ts',
			// Writes `cache_ttl` into the settings singleton, and every instance
			// booting meanwhile takes it for its TTL whatever its namespace:
			// `cache-index-set-expiry` read a 3h override where it set 1m.
			'/tests/db/app/cache-config-broadcast.test.ts',
			// Write `cache_settings` into the same singleton: an instance booting
			// meanwhile would serve, or stop serving, on a layer it never set. One
			// already up never re-reads it: SHARED_SETTINGS_POLL_SECONDS is a day
			// in `common/config.ts`, and both announce on a bus of their own.
			'/tests/db/app/cache-settings.test.ts',
			'/tests/db/app/cache-settings-switch.test.ts',
			// Holds a stats table locked and truncates the stats tables, which every
			// namespace shares: a sibling's drain would wait on the lock, and its rows
			// would be emptied under it.
			'/tests/db/app/cache-stats-truncate-drain.test.ts',
			// Adds an o2m alias to `directus_users` and drops it after: an instance
			// on its own namespace never hears that schema change, and 500s reading
			// a user through the dropped table.
			'/tests/db/routes/users/cache-nested-relation-tags.test.ts',
			// Counts the statements of a user delete, which reads every collection
			// whose foreign key to `directus_users` has an `ON DELETE` rule: one a
			// sibling creates meanwhile adds a select (`test_nested_m2o_task`).
			'/tests/db/routes/users/cache-user-role-writes.test.ts',
			// Writes `auth_login_attempts` 2 into the settings singleton: a sibling
			// that fails its logins meanwhile would suspend its user early.
			'/tests/db/routes/users/account-attempts.test.ts',
			'/tests/db/websocket/auth-public-connects.test.ts',
			'/tests/db/websocket/auth-public-pings.test.ts',
			'/tests/db/websocket/auth-handshake-connects.test.ts',
			'/tests/db/websocket/auth-handshake-pings.test.ts',
			'/tests/db/websocket/auth-strict-connects.test.ts',
			'/tests/db/websocket/auth-strict-pings.test.ts',
			'/tests/db/websocket/general.test.ts',
			'/tests/db/websocket/batch-update.test.ts',
			'/tests/db/websocket/relation-update.test.ts',
			// WebSocket subscriptions starve under the parallel pool's load; run this
			// (split out of m2o.test.ts) sequentially like the other WS suites (#277).
			'/tests/db/routes/items/m2o-max-batch-mutation.test.ts',
			// `no-relation` subscribes to the artists collection over a WebSocket, and
			// this file writes `batch-N` rows into that same collection. Left in the
			// parallel middle its creates reach the subscriber's queue, and
			// `getMessages(1)` returns a row the assertion never asked for.
			'/tests/db/routes/items/batch-insert.test.ts',
			// Reads through the GraphQL schema its given step cached for the user,
			// and every `schemaChanged` drops it: any system write by a sibling,
			// from a collection or field to a user or permission. The read from
			// outside the range then builds a schema without the collection and
			// fails validation before it reaches the refusal under test.
			'/tests/db/routes/items/graphql-ip-gated-read.test.ts',
			'/tests/db/routes/permissions/cache-purge.test.ts',
			'/tests/db/routes/flows/webhook.test.ts',
			// Activates its flows, two on `directus_users` updates: an instance a
			// sibling boots meanwhile loads them, then runs them on its user updates.
			'/tests/db/routes/flows/event-flow-runs.test.ts',
			// Reloading the flow manager unloads every flow for a moment: run beside
			// `event-flow-runs` it would drop the handlers that file waits on.
			'/tests/db/routes/system/singular-write-flows.test.ts',
			// Sets the password policy on the settings singleton, which every user
			// creation of a sibling would then have to satisfy.
			'/tests/db/routes/system/singular-write-users-password-policy.test.ts',
			// Turn public registration on and off in the settings singleton, which a
			// sibling registering or reading the settings would see mid-change.
			'/tests/db/routes/system/singular-write-users-registration.test.ts',
			'/tests/db/routes/system/singular-write-users-address-take-backs.test.ts',
			'/tests/db/routes/system/singular-write-users-mail-link-identities.test.ts',
			// Turns public registration on, like `singular-write-users-registration`.
			'/tests/db/routes/auth/email-provider-env.test.ts',
			// Each saves public registration, turns it on and puts the saved value
			// back after: two side by side, the first to finish closes it under the
			// other's register (`Public registration is disabled`).
			'/tests/db/routes/auth/sso-login.test.ts',
			'/tests/db/routes/auth/sso-login-unmapped.test.ts',
			'/tests/db/routes/auth/sso-prompt-none.test.ts',
			'/tests/db/routes/auth/sso-link.test.ts',
			'/tests/db/routes/auth/sso-address.test.ts',
			'/tests/db/routes/auth/mail-domain.test.ts',
			// Takes the project's name off and gives it a logo, which every mail shows.
			'/tests/db/routes/system/singular-write-users-mail-pages.test.ts',
			// Adds a foreign key column to `directus_users` and drops it after, like
			// `cache-nested-relation-tags`.
			'/tests/db/routes/system/singular-write-users-nested-delete.test.ts',
			// Writes users under fixed keys and emails a sibling could collide with.
			'/tests/db/routes/items/write-user-integrity.test.ts',
			// Saves operations, which reloads every flow, like `singular-write-flows`.
			'/tests/db/routes/system/write-path-flow-operations.test.ts',
			// Saves a flow and its mail operation, which reloads every flow, like
			// `singular-write-flows`.
			'/tests/db/routes/system/singular-write-flows-mail-subject.test.ts',
			// Same, for a frame its custom base lays itself out under.
			'/tests/db/routes/system/singular-write-flows-mail-subject-frame.test.ts',
			// Reloads the extensions, which unregisters every hook and endpoint for
			// a moment.
			'/tests/db/routes/system/write-path-extensions.test.ts',
			// Applies a diff against a schema hash any sibling's schema write moves.
			'/tests/db/routes/system/write-path-apply-diff.test.ts',
			// Subscribes over a WebSocket, like the other WS suites.
			'/tests/db/routes/system/write-path-websocket.test.ts',
			// Turns public registration on and sets the URL allow lists in the
			// settings singleton, like `singular-write-users-registration`.
			'/tests/db/routes/users/write-url-allow-list.test.ts',
			'/tests/db/app/cache.test.ts',
			'/tests/db/app/processes.test.ts',
			'/tests/db/app/pgbouncer.test.ts',
			'/tests/db/app/system-mcp.test.ts',
			// A pm2 daemon each, and their decisions read a CPU duty cycle the
			// parallel middle would distort into any number the assertion asks for.
			'/tests/db/app/autoscale-ramp.test.ts',
			'/tests/db/app/autoscale-config-source.test.ts',
			'/tests/db/app/autoscale-legacy.test.ts',
			'/tests/db/app/autoscale-redis-outage.test.ts',
			'/tests/db/app/autoscale-release.test.ts',
			'/tests/db/app/autoscale-release-proportional.test.ts',
			'/tests/db/app/autoscale-signal.test.ts',
			'/tests/db/app/autoscale-churn.test.ts',
			'/tests/db/app/autoscale-supervisor-restart.test.ts',
			'/tests/db/app/autoscale-supervisor-options.test.ts',
			// Spawns a Directus of its own beside a pm2 daemon, and asserts on a
			// collection window a loaded parallel middle would run out.
			'/tests/db/app/autoscale-processes.test.ts',
			// The same shape again — its own Directus, its own pm2 daemon, and a
			// collection window a loaded parallel middle would run out.
			'/tests/db/app/autoscale-mcp-levers.test.ts',
			// A Directus, a pm2 daemon and an autoscaler, and the claim is what
			// one says about the other two — a suite beside it scaling its own
			// pool reports on the same bus.
			'/tests/db/app/autoscale-pool-health.test.ts',
			// And again, with the pool being what the Directus beside it is
			// waiting on before it will report itself ready at all.
			'/tests/db/app/autoscale-prewarm-health.test.ts',
			'/tests/db/app/autoscale-prewarm-daemon-lost.test.ts',
			// Its release waits for the CPU to fall under a threshold: beside the
			// instances that count statements, the pool came down 6, 4, 2, 1.
			'/tests/db/app/autoscale-prewarm-load.test.ts',
			'/tests/db/routes/collections/schema-cache.test.ts',
			// Reads the whole schema back against a snapshot taken a moment before:
			// a sibling creating its collections in between is a drift.
			'/tests/db/app/schema-diff-cli.test.ts',
			// Drops `relation_alias` from `directus_fields`, and with it the foreign
			// key `relational-alias-foreign-key` expects to refuse its insert.
			'/tests/db/database/relational-alias-migration.test.ts',
		],
		// If specified, only run these tests sequentially
		only: [
			// '/tests/db/seed-database.test.ts',
			// '/common/common.test.ts',
		],
	},
	// The admin `common.test.ts` creates signs every request of the gmail job.
	gmail: {
		before: ['/common/common.test.ts'],
		firstShardOnly: [],
		after: [],
		only: [],
	},
};

// The `after` entries, chains unwrapped, in the order they are declared.
export function flatAfterList(project: BlackboxProject): string[] {
	return sequentialTestsList[project].after.flat();
}

/**
 * Where `testFilePath` sits in the completion barrier `setup/sequential-gate.ts`
 * waits on: a `before` slot counts up from the first file, an `after` slot counts
 * back from the last, and everything else runs once the `before` chain is done.
 *
 * `shardBeforeFiles` and `shardAfterFiles` are the chains THIS shard runs, not
 * the project-wide ones — a shard runs only its share, so a project-wide index
 * would wait on completions that never happen here.
 */
export function getReversedTestIndex(
	testFilePath: string,
	project: BlackboxProject,
	shardBeforeFiles: string[],
	shardAfterFiles: string[],
) {
	const list = sequentialTestsList[project];

	if (list.only.length > 0) {
		for (let index = 0; index < list.only.length; index++) {
			const onlyTest = list.only[index];

			if (onlyTest && testFilePath.includes(onlyTest)) {
				return index;
			}
		}
	}

	for (let index = 0; index < shardBeforeFiles.length; index++) {
		const beforeTest = shardBeforeFiles[index];

		if (beforeTest && testFilePath.includes(beforeTest)) {
			return index;
		}
	}

	for (let index = 0; index < shardAfterFiles.length; index++) {
		const afterTest = shardAfterFiles[index];

		if (afterTest && testFilePath.includes(afterTest)) {
			return 0 - shardAfterFiles.length + index;
		}
	}

	return shardBeforeFiles.length;
}

// An `after` entry is one file, or an ordered chain that has to stay in one
// shard because each of its files reads what the previous one wrote.
type AfterEntry = string | string[];

type SequentialTestsList = {
	before: string[];
	// The subset of `before` that runs on the first shard only.
	firstShardOnly: string[];
	after: AfterEntry[];
	only: string[];
};
