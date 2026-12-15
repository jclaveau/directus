import config, { paths, type Env } from '@common/config';
import {
	cellOfKnownKeys,
	defineFeature,
	loadFeature,
	messageOfDocString,
	parseGherkinTable,
	responseCellOf,
	type StepCallback,
} from '@common/cucumber';
import vendors, { type Vendor } from '@common/get-dbs-to-test';
import { USER } from '@common/variables';
import { awaitDirectusConnection } from '@utils/await-connection';
import { freePortOfWorker } from '@utils/free-port-of-worker';
import { stopSpawnedInstance } from '@utils/stop-spawned-instance';
import { writeExtensionPackage } from '@utils/write-extension-package';
import { spawn, spawnSync, type ChildProcess } from 'child_process';
import knex, { type Knex } from 'knex';
import { load as loadYaml } from 'js-yaml';
import { cloneDeep } from 'lodash-es';
import { createHmac, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect } from 'vitest';
import { startFakeMailbox, type ReceivedMail } from './fake-smtp-mailbox';
import {
	startFakeProviders,
	type MollieHolding,
	type MollieMandate,
	type PaidStripeSession,
	type ReceivedWrite,
	type StripeHolding,
} from './subscription-fake-providers';
import {
	sendRows,
	withKeys,
	type Row,
	type ScenarioKeys,
} from './singular-write-steps';

type PendingSubscriptionSeed = {
	id: number;
	provider: string;
	manager: number;
	beneficiaries_max: number;
	plan_status: string;
	/** Sold above the plan's 10: Mollie must then hold the same amount. */
	custom_amount?: number;
};

type StoredAccess = { user: string; policy: string; managed_by: string };

const BUNDLE_DIRECTORY = join(
	paths.cwd,
	'..',
	'..',
	'packages',
	'core-extensions',
	'subscriptions',
);

const EXAMPLES_DIRECTORY = join(
	paths.cwd,
	'..',
	'..',
	'packages',
	'core-extensions',
	'subscriptions-examples',
);

// The examples' own fake providers, as the preview starts them.
const EXAMPLES_FAKE_SERVER = join(
	EXAMPLES_DIRECTORY,
	'fake-providers',
	'serve-fake-providers.mjs',
);

// The examples' fake pays on this day: a month bought ends on 2099-02-01.
const EXAMPLES_PAID_AT = '2099-01-01';

const EXAMPLES_PAY_PATH = '/subscriptions-examples/pay/';

// What the examples' migrations seed, by name.
const EXAMPLES_POLICY_NAMES = ['Examples member', 'Examples tester'];

const EXAMPLES_TESTER_EMAIL = 'tester@example.com';

const STRIPE_WEBHOOK_SECRET = 'whsec_blackbox';

const MOLLIE_WEBHOOK_SECRET = 'mollie_secret_blackbox';

// Listed after the current one, as while a rotated secret still signs.
const MOLLIE_OLD_WEBHOOK_SECRET = 'mollie_secret_old';

// The sync runs every 10 seconds, after a boot that may still be settling.
const SYNC_POLL = { timeout: 45_000, interval: 500 };

const BUNDLE_TABLES = [
	'subscription_invoices',
	'subscription_invites',
	'subscription_credits',
	'subscription_sync_queue',
	'subscription_events',
	'subscription_beneficiaries',
	'subscription_managers',
	'subscriptions',
	'subscription_plans',
	'subscription_exclusive_groups',
	'subscription_exchange_rates',
];

// The users the features write, as `<prefix>-<id>@example.com` with an `id`
// of three digits.
const SCENARIO_EMAIL_PREFIXES = [
	'payer',
	'friend',
	'invited',
	'other',
	'user',
	'co',
	'known',
	'new',
	'gone',
	'first',
	'second',
	'stale',
	'seated',
	'fresh',
	'joined',
	'again',
];

// The checkout pages the fake providers answer, the row id appended.
const CHECKOUT_PAGES = {
	mollie_page: 'https://www.mollie.com/checkout/tr_checkout_',
	stripe_page: 'https://checkout.stripe.com/c/pay/cs_checkout_',
};

// The names a scenario learns from a response: each scenario learns its own.
const RESPONSE_KEY_NAMES = ['checkout', 'replaced', 'payment'];

type LoadedFeature = ReturnType<typeof loadFeature>;

type FeatureDefinitions = {
	defineAccessFeature: (accessFeature: LoadedFeature) => void;
	defineLifecycleFeature: (stepsFeature: LoadedFeature) => void;
	defineSchemaApplyFeature: (schemaApplyFeature: LoadedFeature) => void;
};

type InstanceOptions = {
	/**
	 * Loads `@scalabus/subscriptions-examples` too, with its fake providers on,
	 * the way the preview boots it: its own fakes then answer the provider
	 * calls, never the ones a scenario says it holds.
	 */
	loadsExamples?: boolean;
};

/**
 * Boots, per vendor, an instance running the bundle beside the fake providers
 * and the fake mailbox, then hands `defineScenarios` the bindings of the steps.
 * Each feature file calls it once: it gets an instance of its own.
 */
export function describeSubscriptionInstance(
	defineScenarios: (featureDefinitions: FeatureDefinitions) => void,
	instanceOptions: InstanceOptions = {},
) {
	describe.each(vendors)('%s', (vendor) => {
		describeVendorInstance(vendor, defineScenarios, instanceOptions);
	});
}

function describeVendorInstance(
	vendor: Vendor,
	defineScenarios: (featureDefinitions: FeatureDefinitions) => void,
	{ loadsExamples = false }: InstanceOptions,
) {
	const vendorEnv: Env = cloneDeep(config.envs)[vendor]!;

	const scenarioKeys: ScenarioKeys = {
		run: randomUUID(),
		keysByName: { ...CHECKOUT_PAGES },
	};

	let database: Knex;
	let fakeProviders: Awaited<ReturnType<typeof startFakeProviders>>;
	let fakeMailbox: Awaited<ReturnType<typeof startFakeMailbox>>;
	let instanceProcess: ChildProcess;
	let packageDirectory: string;
	let examplesProviders: ChildProcess | undefined;
	let storedModuleBar: unknown = null;

	// The instances a scenario boots beside the feature's one.
	const scenarioInstances: ChildProcess[] = [];

	// The instance a scenario's requests go to, the feature's one unless it
	// booted another.
	let scenarioInstanceUrl: string | null = null;

	// The preload sending the provider calls to the fakes a scenario holds.
	let reroutedNodeOptions = '';
	let unreroutedNodeOptions = '';

	// Each `msg` the instance logged, raw: a line that is no JSON is kept whole.
	const loggedMessages: string[] = [];

	// A sync error stays in its queue row: reading it with the rows puts it in
	// the failure's diff, as does a call the fake Mollie has no answer for.
	async function readSyncState(grantedUser: string) {
		return {
			accessRows: await database('directus_access')
				.select('user', 'policy', 'managed_by')
				.where('user', grantedUser),
			syncErrors: await database('subscription_sync_queue')
				.select('last_error')
				.whereNotNull('last_error'),
			unansweredPaths: fakeProviders.unansweredPaths,
		};
	}

	beforeAll(async () => {
		database = knex(config.knexConfig[vendor]!);

		fakeProviders = await startFakeProviders();
		fakeMailbox = await startFakeMailbox();

		packageDirectory = await mkdtemp(join(tmpdir(), 'directus-blackbox-bundle-'));

		await writeExtensionPackage(packageDirectory, {
			'@scalabus/subscriptions': BUNDLE_DIRECTORY,
			'subscriptions-synced-listener': join(
				paths.cwd,
				'extensions',
				'subscriptions-synced-listener',
			),
			...loadsExamples
				? { '@scalabus/subscriptions-examples': EXAMPLES_DIRECTORY }
				: {},
		});

		const reroutePreload = pathToFileURL(
			join(paths.cwd, 'setup', 'reroute-provider-apis.mjs'),
		);

		const instancePort = await freePortOfWorker();

		unreroutedNodeOptions = vendorEnv['NODE_OPTIONS'] ?? '';

		reroutedNodeOptions = [unreroutedNodeOptions, `--import=${reroutePreload}`]
			.filter(Boolean)
			.join(' ');

		Object.assign(vendorEnv, {
			PORT: String(instancePort),
			PUBLIC_URL: `http://127.0.0.1:${instancePort}`,
			PACKAGE_FILE_LOCATION: packageDirectory,
			LOG_STYLE: 'raw',
			// The scenarios read warn and info lines: the default 'error' hides them.
			LOG_LEVEL: vendorEnv['LOG_LEVEL'] === 'error'
				? 'info'
				: vendorEnv['LOG_LEVEL'],
			SUBSCRIPTIONS_MOLLIE_API_KEY: 'test_blackbox',
			SUBSCRIPTIONS_MOLLIE_WEBHOOK_SECRETS:
				`${MOLLIE_WEBHOOK_SECRET},${MOLLIE_OLD_WEBHOOK_SECRET}`,
			SUBSCRIPTIONS_STRIPE_SECRET_KEY: 'sk_test_blackbox',
			SUBSCRIPTIONS_STRIPE_WEBHOOK_SECRET: STRIPE_WEBHOOK_SECRET,
			// The scenarios pay on the fake pay page; unit tests cover the in-page form.
			SUBSCRIPTIONS_CHECKOUT_UI: 'hosted',
			SUBSCRIPTIONS_CREDIT_TIME_UNIT: 'second',
			BLACKBOX_PROVIDERS_PORT: String(fakeProviders.listeningPort),
			SUBSCRIPTIONS_CHECKOUT_URL_ALLOW_LIST: 'https://shop.example.com/ok',
			EMAIL_TRANSPORT: 'smtp',
			EMAIL_SMTP_HOST: '127.0.0.1',
			EMAIL_SMTP_PORT: String(fakeMailbox.listeningPort),
			EMAIL_SMTP_SECURE: 'false',
			EMAIL_SMTP_IGNORE_TLS: 'true',
			NODE_OPTIONS: reroutedNodeOptions,
		});

		// The fakes answer the provider calls through the examples' own reroute,
		// and post their webhooks back to the instance.
		if (loadsExamples) {
			const providersPort = await freePortOfWorker();
			const instanceUrl = vendorEnv['PUBLIC_URL']!;

			storedModuleBar = (await database('directus_settings')
				.first('module_bar'))?.module_bar ?? null;

			Object.assign(vendorEnv, {
				SUBSCRIPTIONS_EXAMPLES_FAKE_PROVIDERS: 'true',
				SUBSCRIPTIONS_EXAMPLES_PROVIDERS_PORT: String(providersPort),
				NODE_OPTIONS: unreroutedNodeOptions,
			});

			examplesProviders = spawn('node', [EXAMPLES_FAKE_SERVER], {
				env: {
					...process.env,
					PUBLIC_URL: instanceUrl,
					SUBSCRIPTIONS_EXAMPLES_DIRECTUS_URL: instanceUrl,
					SUBSCRIPTIONS_EXAMPLES_PROVIDERS_PORT: String(providersPort),
					SUBSCRIPTIONS_EXAMPLES_FAKE_PAID_AT: EXAMPLES_PAID_AT,
					SUBSCRIPTIONS_STRIPE_WEBHOOK_SECRET: STRIPE_WEBHOOK_SECRET,
					SUBSCRIPTIONS_MOLLIE_WEBHOOK_SECRETS: MOLLIE_WEBHOOK_SECRET,
				},
			});

			const startedProviders = examplesProviders;

			await new Promise<void>((resolveListening, rejectListening) => {
				let providersOutput = '';

				const readOutput = (outputChunk: Buffer) => {
					providersOutput += String(outputChunk);

					if (providersOutput.includes('Fake Stripe and Mollie listening')) {
						resolveListening();
					}
				};

				startedProviders.stdout!.on('data', readOutput);
				startedProviders.stderr!.on('data', readOutput);

				startedProviders.on('exit', (exitCode) => {
					rejectListening(new Error(
						'The examples\' fake providers exited with'
						+ ` ${JSON.stringify(exitCode)}: ${JSON.stringify(providersOutput)}`,
					));
				});
			});

			Object.assign(scenarioKeys.keysByName, {
				public_url: instanceUrl,
				pay: EXAMPLES_PAY_PATH,
			});
		}

		const bootstrapRun = spawnSync('node', [paths.cli, 'bootstrap'], {
			cwd: paths.cwd,
			env: vendorEnv,
		});

		if (bootstrapRun.status !== 0) {
			throw new Error(
				`The bootstrap exited with ${JSON.stringify(bootstrapRun.status)}:`
				+ ` ${JSON.stringify(bootstrapRun.stderr.toString())}`,
			);
		}

		instanceProcess = spawn('node', [paths.cli, 'start'], {
			cwd: paths.cwd,
			env: vendorEnv,
		});

		let unendedLogLine = '';

		instanceProcess.stdout!.on('data', (logChunk) => {
			const logLines = `${unendedLogLine}${String(logChunk)}`.split('\n');
			unendedLogLine = logLines.pop()!;

			for (const logLine of logLines) {
				loggedMessages.push(readLogMessage(logLine));
			}
		});

		await awaitDirectusConnection(instancePort);

		// The bundle stores the ECB's rates on its first minute tick past boot;
		// expect.poll runs only inside a test.
		const ratesDeadline = Date.now() + 75_000;

		while (await database('subscription_exchange_rates')
			.first('id') === undefined) {
			if (Date.now() > ratesDeadline) {
				throw new Error(
					'No row in subscription_exchange_rates 75s past the boot',
				);
			}

			await new Promise((resolveWait) => setTimeout(resolveWait, 1000));
		}

		// A postgres sequence ignores the ids the seeds name: started past them
		// all, a checkout's row collides with none. Sqlite and MariaDB count from
		// the highest stored id.
		if (vendor === 'postgres' || vendor === 'postgres10') {
			await database.raw(
				'select setval(pg_get_serial_sequence(?, ?), ?)',
				['subscriptions', 'id', 100_000],
			);
		}
	}, 180_000);

	afterAll(async () => {
		await stopSpawnedInstance(instanceProcess);

		for (const scenarioInstance of scenarioInstances) {
			await stopSpawnedInstance(scenarioInstance);
		}

		await stopSpawnedInstance(examplesProviders);

		for (const bundleTable of BUNDLE_TABLES) {
			await database.schema.dropTableIfExists(bundleTable);
		}

		// Every version of the bundle, a migration added later included.
		await database('directus_migrations')
			.where('version', 'like', '@scalabus/subscriptions:%')
			.delete();

		// Rows naming a dropped table: a later file's schema read would find them,
		// and the next subscription file's migrations insert them again.
		await database('directus_relations')
			.whereIn('one_collection', BUNDLE_TABLES)
			.orWhereIn('many_collection', BUNDLE_TABLES)
			.delete();

		await database('directus_fields')
			.whereIn('collection', BUNDLE_TABLES)
			.delete();

		await database('directus_presets')
			.whereIn('collection', BUNDLE_TABLES)
			.delete();

		// The children first: `group` references the parent's row.
		await database('directus_collections')
			.whereIn('collection', BUNDLE_TABLES)
			.whereNotNull('group')
			.delete();

		await database('directus_collections')
			.whereIn('collection', BUNDLE_TABLES)
			.delete();

		// Deleting a user or a policy takes its access rows along.
		await database('directus_users')
			.whereIn('email', [
				'subscribed@example.com',
				'no-access@example.com',
				'refused@example.com',
			])
			.orWhere('email', 'like', 'lifecycle-%@example.com')
			.orWhere((scenarioEmails) => {
				for (const emailPrefix of SCENARIO_EMAIL_PREFIXES) {
					scenarioEmails.orWhere(
						'email',
						'like',
						`${emailPrefix}-___@example.com`,
					);
				}
			})
			.delete();

		await database('directus_policies')
			.whereIn('name', ['Pro plan', 'Other policy', 'Direct policy'])
			.orWhere('name', 'like', 'Lifecycle %')
			.orWhere('name', 'like', 'Mine %')
			.orWhere('name', 'like', 'Checkout %')
			.orWhere('name', 'like', 'Pro %')
			.delete();

		// The rest the examples seeded, once their plans are dropped with the
		// bundle's tables; the module bar put back as it was.
		if (loadsExamples) {
			await database('directus_migrations')
				.where('version', 'like', '@scalabus/subscriptions-examples:%')
				.delete();

			const examplesPolicies = await database('directus_policies')
				.whereIn('name', EXAMPLES_POLICY_NAMES)
				.pluck('id');

			await database('directus_permissions')
				.whereIn('policy', examplesPolicies)
				.delete();

			await database('directus_access')
				.whereIn('policy', examplesPolicies)
				.delete();

			await database('directus_users')
				.where('email', EXAMPLES_TESTER_EMAIL)
				.delete();

			await database('directus_roles')
				.whereIn('name', EXAMPLES_POLICY_NAMES)
				.delete();

			await database('directus_policies')
				.whereIn('id', examplesPolicies)
				.delete();

			await database('directus_settings')
				.update({
					module_bar: storedModuleBar === null
						|| typeof storedModuleBar === 'string'
						? storedModuleBar
						: JSON.stringify(storedModuleBar),
				});
		}

		await database.destroy();

		await fakeProviders.stopListening();
		await fakeMailbox.stopListening();

		await rm(packageDirectory, { recursive: true, force: true });
	}, 60_000);

	// A `subscriptions` row stating no dates is seeded at the time it is written.
	function seedRows(tableName: string, rowsTable: Record<string, string>[]) {
		const seededRows = parseGherkinTable(JSON.parse(withKeys(
			JSON.stringify(rowsTable),
			scenarioKeys,
		)));

		if (tableName !== 'subscriptions') {
			return database(tableName).insert(seededRows);
		}

		const seededAt = new Date();

		// A row takes its plan's group, which the plan FK requires.
		return database(tableName).insert(seededRows.map((seededRow) => {
			return {
				date_created: seededAt,
				date_updated: seededAt,
				exclusive_group_copy: database('subscription_plans')
					.select('exclusive_group')
					.where('id', seededRow['plan']),
				...seededRow,
			};
		}));
	}

	// A table too wide for a row per line.
	type ColumnValueRow = { column: string; value: string };

	function readColumnRow(columnsTable: ColumnValueRow[]) {
		return Object.fromEntries(columnsTable.map(({ column, value }) => {
			return [column, withKeys(value, scenarioKeys)];
		}));
	}

	function seedColumnRow(
		tableName: string,
		columnsTable: ColumnValueRow[],
	) {
		return seedRows(tableName, [readColumnRow(columnsTable)]);
	}

	// Everything held stays held, so an hourly reconcile falling in a later
	// scenario finds its answer.
	function holdSubscription(columnsTable: ColumnValueRow[]) {
		fakeProviders.holdAtMollie(
			parseGherkinTable<MollieHolding>([readColumnRow(columnsTable)])[0]!,
		);
	}

	function holdFirstPayment(columnsTable: ColumnValueRow[]) {
		fakeProviders.holdFirstPaymentAtMollie(
			parseGherkinTable<MollieHolding>([readColumnRow(columnsTable)])[0]!,
		);
	}

	function holdMandate(columnsTable: ColumnValueRow[]) {
		fakeProviders.holdMandateAtMollie(
			parseGherkinTable<MollieMandate>([readColumnRow(columnsTable)])[0]!,
		);
	}

	function holdStripeSubscription(columnsTable: ColumnValueRow[]) {
		fakeProviders.holdAtStripe(
			parseGherkinTable<StripeHolding>([readColumnRow(columnsTable)])[0]!,
		);
	}

	function payStripeSession(columnsTable: ColumnValueRow[]) {
		fakeProviders.payStripeSession(
			parseGherkinTable<PaidStripeSession>([readColumnRow(columnsTable)])[0]!,
		);
	}

	function forgetSubscription(subscriptionId: string) {
		fakeProviders.forgetSubscription(subscriptionId);
	}

	// The providers of the scenario's pending subscriptions: a table holding a
	// column or rows per provider is read for the one provider found there.
	let scenarioProviders: string[] = [];

	function readScenarioProvider(): string {
		if (scenarioProviders.length !== 1) {
			throw new Error(
				'A table per provider is read for the one provider of the'
				+ ' scenario\'s pending subscriptions, which seeded'
				+ ` ${JSON.stringify(scenarioProviders)}`,
			);
		}

		return scenarioProviders[0]!;
	}

	// `| column | mollie | stripe |`: an empty cell leaves its row out.
	function readProviderColumn(
		providerTable: Record<string, string>[],
	): ColumnValueRow[] {
		const scenarioProvider = readScenarioProvider();

		if (!(scenarioProvider in providerTable[0]!)) {
			throw new Error(
				`This table holds no column for ${JSON.stringify(scenarioProvider)}:`
				+ ` ${JSON.stringify(Object.keys(providerTable[0]!))}`,
			);
		}

		return providerTable
			.filter((providerRow) => providerRow[scenarioProvider] !== '')
			.map((providerRow) => {
				return {
					column: providerRow['column']!,
					value: providerRow[scenarioProvider]!,
				};
			});
	}

	// A table with a `provider` column keeps the rows of the scenario's provider,
	// and any other table is kept whole.
	function keepProviderRows<TableRow extends Record<string, string>>(
		rowsTable: TableRow[],
	): TableRow[] {
		if (!('provider' in rowsTable[0]!)) {
			return rowsTable;
		}

		const scenarioProvider = readScenarioProvider();

		const providerRows = rowsTable
			.filter((tableRow) => tableRow['provider'] === scenarioProvider)
			.map(({ provider: _provider, ...keptCells }) => keptCells as TableRow);

		if (providerRows.length === 0) {
			throw new Error(
				`This table holds no row for ${JSON.stringify(scenarioProvider)}:`
				+ ` ${JSON.stringify(rowsTable)}`,
			);
		}

		return providerRows;
	}

	function holdProviderSubscription(providerTable: Record<string, string>[]) {
		const columnsTable = readProviderColumn(providerTable);
		const scenarioProvider = readScenarioProvider();

		if (scenarioProvider === 'mollie') {
			return holdSubscription(columnsTable);
		}

		if (scenarioProvider === 'stripe') {
			return holdStripeSubscription(columnsTable);
		}

		throw new Error(
			`No fake provider holds a subscription for`
			+ ` ${JSON.stringify(scenarioProvider)}`,
		);
	}

	// An expiry event tells of a checkout the fake provider then holds expired.
	function sendProviderEvents(
		rowsTable: { provider: string; type: string; entity: string }[],
	) {
		const providerRows = keepProviderRows(rowsTable);
		const scenarioProvider = readScenarioProvider();

		for (const { type: eventType, entity } of providerRows) {
			if (eventType === 'payment.expired') {
				fakeProviders.expirePaymentAtMollie(withKeys(entity, scenarioKeys));
			}

			if (eventType === 'checkout.session.expired') {
				fakeProviders.expireSessionAtStripe(withKeys(entity, scenarioKeys));
			}
		}

		if (scenarioProvider === 'mollie') {
			return sendMollieEvents(providerRows);
		}

		if (scenarioProvider === 'stripe') {
			return sendStripeEvents(providerRows.map(({ type, entity }) => {
				return { type, subscription: entity };
			}));
		}

		throw new Error(
			`No fake provider sends events for ${JSON.stringify(scenarioProvider)}`,
		);
	}

	async function seedPendingSubscriptions(rowsTable: Record<string, string>[]) {
		const seededRows = parseGherkinTable<PendingSubscriptionSeed>(rowsTable);

		scenarioProviders = [...new Set(seededRows.map((pendingSeed) => {
			return pendingSeed.provider;
		}))];

		for (const pendingSeed of seededRows) {
			const { id: seedId, manager: managerSeed } = pendingSeed;
			const seededPolicy = withKeys(`<policy_${seedId}>`, scenarioKeys);
			const seededManager = withKeys(`<user_${managerSeed}>`, scenarioKeys);
			const seededAt = new Date();

			await database('directus_policies').insert({
				id: seededPolicy,
				name: `Lifecycle ${seedId}`,
			});

			// A manager of several subscriptions is seeded with the first.
			if (managerSeed === seedId) {
				await database('directus_users').insert({
					id: seededManager,
					email: `lifecycle-${seedId}@example.com`,
					token: `lifecycle-${seedId}-token`,
				});
			}

			await database('subscription_plans').insert({
				id: seedId,
				code: `plan-${seedId}`,
				name: `Plan ${seedId}`,
				policy: seededPolicy,
				amount: 10,
				currency: 'EUR',
				interval: '{"months":1}',
				beneficiaries_max: pendingSeed.beneficiaries_max,
				status: pendingSeed.plan_status,
			});

			await database('subscriptions').insert({
				id: seedId,
				plan: seedId,
				provider: pendingSeed.provider,
				status: 'pending',
				custom_amount: pendingSeed.custom_amount ?? null,
				date_created: seededAt,
				date_updated: seededAt,
			});

			await database('subscription_managers').insert({
				subscription: seedId,
				user: seededManager,
			});

			await database('subscription_beneficiaries').insert({
				subscription: seedId,
				user: seededManager,
			});
		}
	}

	// Signed like Stripe, which `sendRows` cannot do: the signature covers the
	// exact bytes and the time they are sent at.
	async function sendStripeEvents(
		rowsTable: { type: string; subscription: string }[],
	) {
		for (const { type: eventType, subscription } of rowsTable) {
			const eventBody = JSON.stringify({
				id: 'evt_blackbox',
				object: 'event',
				type: eventType,
				data: {
					object: {
						id: withKeys(subscription, scenarioKeys),
						object: eventType.startsWith('checkout.session.')
							? 'checkout.session'
							: 'subscription',
					},
				},
			});

			const signedAt = Math.floor(Date.now() / 1000);

			const eventSignature = createHmac('sha256', STRIPE_WEBHOOK_SECRET)
				.update(`${signedAt}.${eventBody}`)
				.digest('hex');

			const stripeResponse = await fetch(
				`${vendorEnv['PUBLIC_URL']}/subscriptions/webhooks/stripe`,
				{
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						'Stripe-Signature': `t=${signedAt},v1=${eventSignature}`,
					},
					body: eventBody,
				},
			);

			expect(stripeResponse.status).toBe(200);
		}
	}

	// Signed like Mollie's next-gen webhook, which `sendRows` cannot do: the
	// signature covers the exact bytes sent.
	async function sendMollieEvents(
		rowsTable: { type: string; entity: string }[],
	) {
		for (const { type: eventType, entity } of rowsTable) {
			const eventBody = JSON.stringify({
				resource: 'event',
				id: 'event_blackbox',
				type: eventType,
				...entity === ''
					? {}
					: { entityId: withKeys(entity, scenarioKeys) },
			});

			const eventSignature = createHmac('sha256', MOLLIE_WEBHOOK_SECRET)
				.update(eventBody)
				.digest('hex');

			const mollieResponse = await fetch(
				`${vendorEnv['PUBLIC_URL']}/subscriptions/webhooks/mollie`,
				{
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						'X-Mollie-Signature': `sha256=${eventSignature}`,
					},
					body: eventBody,
				},
			);

			expect(mollieResponse.status).toBe(200);
		}
	}

	// The event cell names the secret signing it, listed by the instance or not.
	async function sendSignedMollieEvents(
		rowsTable: { event: string; response: string }[],
	) {
		for (const { event: eventText, response: responseText } of rowsTable) {
			const { secret: signingSecret, ...eventFields } = cellOfKnownKeys<{
				secret: string;
				type: string;
				entityId: string;
			}>(
				'request',
				loadYaml(eventText),
				['secret', 'type', 'entityId'],
				'subscription-steps.ts',
			);

			const expectedResponse = responseCellOf<object>(
				loadYaml(responseText),
				['code', 'body'],
				'subscription-steps.ts',
			);

			const eventBody = JSON.stringify({
				resource: 'event',
				id: 'event_blackbox',
				...eventFields,
			});

			const eventSignature = createHmac('sha256', signingSecret)
				.update(eventBody)
				.digest('hex');

			const mollieResponse = await fetch(
				`${vendorEnv['PUBLIC_URL']}/subscriptions/webhooks/mollie`,
				{
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						'X-Mollie-Signature': `sha256=${eventSignature}`,
					},
					body: eventBody,
				},
			);

			const receivedText = await mollieResponse.text();

			expect({
				code: mollieResponse.status,
				body: receivedText === ''
					? undefined
					: JSON.parse(receivedText),
			}).toMatchObject(expectedResponse);
		}
	}

	// A database hands a date back in its own type: JSON reads it as the table does.
	async function readStoredRows(
		rowsQuery: Knex.QueryBuilder,
		withSyncErrors: boolean,
	) {
		return {
			storedRows: JSON.parse(JSON.stringify(await rowsQuery)),
			syncErrors: withSyncErrors
				? await database('subscription_sync_queue')
					.select('last_error')
					.whereNotNull('last_error')
				: [],
			unansweredPaths: fakeProviders.unansweredPaths,
		};
	}

	function expectEventualRows(
		readRowsQuery: () => Knex.QueryBuilder,
		expectedRows: unknown[],
		withSyncErrors = true,
	) {
		return expect.poll(() => {
			return readStoredRows(readRowsQuery(), withSyncErrors);
		}, SYNC_POLL)
			.toEqual({
				storedRows: expectedRows,
				syncErrors: [],
				unansweredPaths: [],
			});
	}

	function readExpectedRows<ExpectedRow extends Record<string, unknown>>(
		rowsTable: Record<string, string>[],
	) {
		return parseGherkinTable<ExpectedRow>(
			JSON.parse(withKeys(JSON.stringify(rowsTable), scenarioKeys)),
		);
	}

	function expectStoredSubscription(
		subscriptionId: string,
		rowsTable: Record<string, string>[],
	) {
		const providerRows = keepProviderRows(rowsTable);

		return expectEventualRows(
			() => {
				return database('subscriptions')
					.select(Object.keys(providerRows[0]!))
					.where('provider_subscription_id', subscriptionId);
			},
			readExpectedRows(providerRows),
		);
	}

	// `continues` holds a row id, which a scenario cannot know up front.
	function expectContinuedSubscription(
		subscriptionId: string,
		continuedSubscriptionId: string,
	) {
		return expectEventualRows(
			() => {
				return database('subscriptions')
					.join(
						'subscriptions as continued_subscriptions',
						'continued_subscriptions.id',
						'subscriptions.continues',
					)
					.select('continued_subscriptions.provider_subscription_id')
					.where('subscriptions.provider_subscription_id', subscriptionId);
			},
			[{ provider_subscription_id: continuedSubscriptionId }],
		);
	}

	function expectBeneficiaries(
		subscriptionId: string,
		rowsTable: Record<string, string>[],
	) {
		return expectEventualRows(
			() => {
				return database('subscription_beneficiaries')
					.join(
						'subscriptions',
						'subscriptions.id',
						'subscription_beneficiaries.subscription',
					)
					.select(Object.keys(rowsTable[0]!).map((columnName) => {
						return `subscription_beneficiaries.${columnName}`;
					}))
					.where('subscriptions.provider_subscription_id', subscriptionId)
					.orderBy('subscription_beneficiaries.id');
			},
			readExpectedRows(rowsTable),
		);
	}

	// Hundreds of lines get logged and vitest prints an array past a few
	// items as `[ …(61) ]`: a failure names the last lines sharing the
	// expected message's first word, so it shows what came instead.
	async function expectLoggedMessage(loggedDocString: string) {
		const expectedMessage = withKeys(
			messageOfDocString(loggedDocString),
			scenarioKeys,
		);

		const leadingWord = expectedMessage.split(' ')[0]!;

		try {
			await expect.poll(() => loggedMessages, SYNC_POLL)
				.toContain(expectedMessage);
		}
		catch {
			const sameWordMessages = loggedMessages.filter((loggedMessage) => {
				return loggedMessage.startsWith(leadingWord);
			});

			throw new Error(
				`${JSON.stringify(expectedMessage)} was never logged; the last`
				+ ` ${JSON.stringify(leadingWord)} lines:`
				+ ` ${JSON.stringify(sameWordMessages.slice(-8), null, 2)}`,
			);
		}
	}

	function expectSubscriptionEvents(
		subscriptionId: string,
		rowsTable: Record<string, string>[],
	) {
		const providerRows = keepProviderRows(rowsTable);

		return expectEventualRows(
			() => {
				return database('subscription_events')
					.join(
						'subscriptions',
						'subscriptions.id',
						'subscription_events.subscription',
					)
					.select(Object.keys(providerRows[0]!).map((columnName) => {
						return `subscription_events.${columnName}`;
					}))
					.where('subscriptions.provider_subscription_id', subscriptionId)
					.orderBy('subscription_events.id');
			},
			readExpectedRows(providerRows),
		);
	}

	// Each body as the YAML of its JSON: a body that is no JSON fails the poll.
	function expectUnreadableWebhooks(webhooksDocString: string) {
		return expect.poll(async () => {
			const unreadableRows = await database('subscription_events')
				.select('payload')
				.where('source', 'webhook_unreadable')
				.orderBy('id');

			return unreadableRows.map((unreadableRow) => {
				return JSON.parse(unreadableRow.payload);
			});
		}, SYNC_POLL)
			.toEqual(loadYaml(webhooksDocString));
	}

	// Without the sync errors: the row may well hold the error being asserted.
	function expectQueueRows(rowsTable: Record<string, string>[]) {
		const expectedRows = readExpectedRows<{ resource_id: string }>(rowsTable);

		return expectEventualRows(
			() => {
				return database('subscription_sync_queue')
					.select(Object.keys(rowsTable[0]!))
					.whereIn(
						'resource_id',
						expectedRows.map((expectedRow) => {
							return expectedRow.resource_id;
						}),
					)
					.orderBy('resource_id');
			},
			expectedRows,
			false,
		);
	}

	function expectNoQueueRow(resourceId: string) {
		return expectEventualRows(
			() => {
				return database('subscription_sync_queue')
					.select('resource_id')
					.where('resource_id', resourceId);
			},
			[],
		);
	}

	function expectNoProviderQueueRow(
		rowsTable: { provider: string; resource_id: string }[],
	) {
		const providerRows = keepProviderRows(rowsTable);

		if (providerRows.length !== 1) {
			throw new Error(
				'Expected one resource for the scenario\'s provider, got'
				+ ` ${JSON.stringify(providerRows)}`,
			);
		}

		return expectNoQueueRow(withKeys(providerRows[0]!.resource_id, scenarioKeys));
	}

	// A `write` cell is the YAML of one write, a write without `body` having none.
	function readExpectedWrites(
		rowsTable: Record<string, string>[],
	): ReceivedWrite[] {
		const providerRows = keepProviderRows(rowsTable);

		if (!('write' in providerRows[0]!)) {
			return parseGherkinTable<ReceivedWrite>(
				JSON.parse(withKeys(JSON.stringify(providerRows), scenarioKeys)),
			);
		}

		return providerRows.map(({ write: writeYaml }) => {
			return {
				body: null,
				...loadYaml(withKeys(writeYaml!, scenarioKeys)) as object,
			} as ReceivedWrite;
		});
	}

	// One parameter: jest-cucumber hands a step function declaring more than its
	// arguments a callback, and waits on it until the scenario times out.
	function expectReceivedWrites(rowsTable: Record<string, string>[]) {
		return expectReceivedWritesAt(rowsTable, undefined);
	}

	async function expectReceivedWritesAt(
		rowsTable: Record<string, string>[],
		keptPath: string | undefined,
	) {
		await expect.poll(() => {
			return fakeProviders.receivedWrites
				.filter((receivedWrite) => {
					return keptPath === undefined || receivedWrite.path === keptPath;
				})
				.map(comparableWrite);
		}, SYNC_POLL)
			.toEqual(readExpectedWrites(rowsTable).map(comparableWrite));

		fakeProviders.receivedWrites.length = 0;
	}

	function expectNoWrite() {
		expect(fakeProviders.receivedWrites).toEqual([]);
	}

	// A subscription too wide for a row: one line per field of the JSON body.
	// The writes that came before it, such as its checkout's, are not read.
	async function expectCreatedSubscription(
		customerId: string,
		fieldsTable: { field: string; value: string }[],
	) {
		const subscriptionsPath = `/v2/customers/${
			withKeys(customerId, scenarioKeys)}/subscriptions`;

		await expectReceivedWritesAt(
			[{
				method: 'POST',
				path: subscriptionsPath,
				body: JSON.stringify(Object.fromEntries(
					parseGherkinTable(JSON.parse(withKeys(
						JSON.stringify(fieldsTable),
						scenarioKeys,
					))).map(({ field, value }) => {
						return [field, value];
					}),
				)),
			}],
			subscriptionsPath,
		);
	}

	// A checkout names the provider a table per provider is read for.
	// A `provider` column keeps the rows whose payload sends that provider: an
	// outline's `provider: <provider>` picks its own example's rows.
	function keepSentProviderRows(allRows: Row[]): Row[] {
		if (!('provider' in allRows[0]!)) {
			return allRows;
		}

		return (allRows as (Row & { provider: string })[])
			.filter((providerRow) => {
				const { payload: sentPayload } = loadYaml(providerRow.request) as {
					payload?: { provider?: unknown };
				};

				if (typeof sentPayload?.provider !== 'string') {
					throw new Error(
						'A row of a table with a provider column sends no provider:'
						+ ` ${JSON.stringify(providerRow.request)}`,
					);
				}

				if (!['stripe', 'mollie'].includes(providerRow.provider)) {
					throw new Error(
						'A provider cell names no provider:'
						+ ` ${JSON.stringify(providerRow.provider)}`,
					);
				}

				return sentPayload.provider === providerRow.provider;
			})
			.map(({ provider: _provider, ...keptCells }) => keptCells);
	}

	function sendRequestRows(allRows: Row[]) {
		const rowsTable = keepSentProviderRows(allRows);

		for (const { request: requestText } of rowsTable) {
			if (!requestText.includes('/subscriptions/checkout')) {
				continue;
			}

			const { payload: checkoutPayload } = loadYaml(requestText) as {
				payload?: { provider?: unknown };
			};

			if (typeof checkoutPayload?.provider === 'string') {
				scenarioProviders = [
					...new Set([...scenarioProviders, checkoutPayload.provider]),
				];
			}
		}

		return sendRows(
			{
				vendor,
				instanceUrl: () => scenarioInstanceUrl ?? vendorEnv['PUBLIC_URL']!,
				scenarioKeys,
			},
			rowsTable,
			false,
		);
	}

	async function expectStoredAccess(rowsTable: Record<string, string>[]) {
		expect(rowsTable).toHaveLength(1);

		const storedAccess = parseGherkinTable<StoredAccess>(JSON.parse(withKeys(
			JSON.stringify(rowsTable),
			scenarioKeys,
		)))[0]!;

		await expect.poll(() => readSyncState(storedAccess.user), SYNC_POLL)
			.toEqual({
				accessRows: [storedAccess],
				syncErrors: [],
				unansweredPaths: [],
			});

		const grantedRow = await database('directus_access')
			.first('id')
			.where('user', storedAccess.user);

		scenarioKeys.keysByName['granted_access'] = grantedRow.id;
	}

	async function expectNoAccess(rowsTable: Record<string, string>[]) {
		expect(rowsTable).toHaveLength(1);

		const [{ user: grantedUser }] = parseGherkinTable<{ user: string }>(
			JSON.parse(withKeys(JSON.stringify(rowsTable), scenarioKeys)),
		) as [{ user: string }];

		await expect.poll(() => readSyncState(grantedUser), SYNC_POLL)
			.toEqual({ accessRows: [], syncErrors: [], unansweredPaths: [] });
	}

	let cliRun: { status: number | null; stdout: string; stderr: string }
		| undefined;

	// Not spawnSync: the fake providers a command calls answer from this process.
	async function runCli(
		cliArguments: string,
		variablesTable: { variable: string; value: string }[],
	) {
		const cliProcess = spawn('node', [paths.cli, ...cliArguments.split(' ')], {
			cwd: paths.cwd,
			env: {
				...vendorEnv,
				...Object.fromEntries(variablesTable.map(({ variable, value }) => {
					return [variable, value];
				})),
			},
			timeout: 60_000,
		});

		const stdoutChunks: Buffer[] = [];
		const stderrChunks: Buffer[] = [];

		cliProcess.stdout.on('data', (outputChunk: Buffer) => {
			stdoutChunks.push(outputChunk);
		});

		cliProcess.stderr.on('data', (outputChunk: Buffer) => {
			stderrChunks.push(outputChunk);
		});

		const exitStatus = await new Promise<number | null>((resolve, reject) => {
			cliProcess.on('error', reject);
			cliProcess.on('close', resolve);
		});

		cliRun = {
			status: exitStatus,
			stdout: Buffer.concat(stdoutChunks)
				.toString(),
			stderr: Buffer.concat(stderrChunks)
				.toString(),
		};
	}

	function expectCliExit(exitStatus: string, loggedDocString: string) {
		expect({
			status: cliRun?.status,
			// stderr too: a refused command logs its error there.
			messages: `${cliRun?.stdout}\n${cliRun?.stderr}`
				.split('\n')
				.map(readLogMessage),
		})
			.toEqual({
				status: Number(exitStatus),
				messages: expect.arrayContaining([
					messageOfDocString(loggedDocString),
				]),
			});
	}

	function defineAccessFeature(accessFeature: LoadedFeature) {
		const accessScenarios = accessFeature.scenarios;

		defineFeature(accessFeature, (scenario) => {
			scenario(accessScenarios[0]!.title, ({ given, when, then, and }) => {
				given(/^the rows of (\w+):$/, seedRows);
				and(/^the rows of (\w+):$/, seedRows);
				and(/^the rows of (\w+):$/, seedRows);
				and(/^the rows of (\w+):$/, seedRows);
				and(/^the rows of (\w+):$/, seedRows);
				and(/^the rows of (\w+):$/, seedRows);
				and('Mollie holds this subscription:', holdSubscription);
				when('Mollie sends these events:', sendMollieEvents);
				then('this access is eventually stored:', expectStoredAccess);
				and('these requests get these responses:', sendRequestRows);
				when('Mollie holds this subscription:', holdSubscription);
				and('Mollie sends these events:', sendMollieEvents);
				then('this user eventually holds no access:', expectNoAccess);
			}, 180_000);

			scenario(accessScenarios[1]!.title, ({ given, then, and }) => {
				given(/^the rows of (\w+):$/, seedRows);
				and(/^the rows of (\w+):$/, seedRows);
				and(/^the rows of (\w+):$/, seedRows);
				and(/^this row of (\w+):$/, seedColumnRow);
				and(/^the rows of (\w+):$/, seedRows);
				then('these requests get these responses:', sendRequestRows);
			}, 60_000);
		});
	}

	const lifecycleSteps: [RegExp, StepCallback][] = [
		[
			/^these pending subscriptions, each with its own plan:$/,
			seedPendingSubscriptions,
		],
		[/^the rows of (\w+):$/, seedRows],
		[/^this row of (\w+):$/, seedColumnRow],
		[/^Mollie holds this subscription:$/, holdSubscription],
		[/^Mollie holds this mandate:$/, holdMandate],
		[/^Mollie holds this first payment:$/, holdFirstPayment],
		[/^Stripe holds this subscription:$/, holdStripeSubscription],
		[/^Stripe holds this paid checkout session:$/, payStripeSession],
		[/^the provider holds this subscription:$/, holdProviderSubscription],
		[
			/^(?:Mollie|Stripe|the provider) no longer holds subscription (\S+)$/,
			forgetSubscription,
		],
		[/^these requests get these responses:$/, sendRequestRows],
		[/^Stripe sends these events:$/, sendStripeEvents],
		[/^Mollie sends these events:$/, sendMollieEvents],
		[/^the provider sends these events:$/, sendProviderEvents],
		[/^these Mollie events get these responses:$/, sendSignedMollieEvents],
		[/^this access is eventually stored:$/, expectStoredAccess],
		[/^this user eventually holds no access:$/, expectNoAccess],
		[/^subscription (\S+) is eventually stored:$/, expectStoredSubscription],
		[/^the events of subscription (\S+) are eventually:$/, expectSubscriptionEvents],
		[
			/^these unreadable webhooks are eventually stored:$/,
			expectUnreadableWebhooks,
		],
		[
			/^subscription (\S+) eventually continues (\S+)$/,
			expectContinuedSubscription,
		],
		[
			/^the beneficiaries of subscription (\S+) are eventually:$/,
			expectBeneficiaries,
		],
		[/^the instance eventually logged:$/, expectLoggedMessage],
		[/^these sync queue rows are eventually stored:$/, expectQueueRows],
		[
			/^the sync queue eventually holds no row for this resource:$/,
			expectNoProviderQueueRow,
		],
		[/^the sync queue eventually holds no row for (\S+)$/, expectNoQueueRow],
		[/^the providers eventually received these writes:$/, expectReceivedWrites],
		[/^the providers received no write$/, expectNoWrite],
		[
			/^Mollie eventually received this subscription for (\S+):$/,
			expectCreatedSubscription,
		],
		[
			/^an instance loading both extensions, with no fake providers$/,
			async () => {
				const plainPort = await freePortOfWorker();

				const plainEnv: Env = {
					...vendorEnv,
					PORT: String(plainPort),
					PUBLIC_URL: `http://127.0.0.1:${plainPort}`,
					NODE_OPTIONS: reroutedNodeOptions,
				};

				delete plainEnv['SUBSCRIPTIONS_EXAMPLES_FAKE_PROVIDERS'];
				delete plainEnv['SUBSCRIPTIONS_EXAMPLES_PROVIDERS_PORT'];

				scenarioInstances.push(spawn('node', [paths.cli, 'start'], {
					cwd: paths.cwd,
					env: plainEnv,
				}));

				await awaitDirectusConnection(plainPort);

				scenarioInstanceUrl = plainEnv['PUBLIC_URL']!;
			},
		],
		[/^the CLI runs (.+) with these variables:$/, runCli],
		[/^the CLI exited with (\d+), having logged:$/, expectCliExit],
		[
			/^the mailbox eventually holds these mails:$/,
			(mailsTable: ReceivedMail[]) => {
				return expect.poll(() => fakeMailbox.receivedMails, SYNC_POLL)
					.toEqual(mailsTable);
			},
		],
	];

	type DiffEntry = { collection: string; diff: { kind: string }[] };

	let appliedDiff: Record<'collections' | 'fields' | 'relations', DiffEntry[]>
		| undefined;

	function sendAsAdmin(method: string, routePath: string, payload?: unknown) {
		return fetch(`${vendorEnv['PUBLIC_URL']}${routePath}`, {
			method,
			headers: {
				'Authorization': `Bearer ${USER.ADMIN.TOKEN}`,
				'Content-Type': 'application/json',
			},
			body: payload === undefined
				? undefined
				: JSON.stringify(payload),
		});
	}

	// Another file moving the schema between the diff and the apply makes the
	// hash stale: the apply is then taken again from a fresh snapshot.
	async function applySnapshotWithout(droppedCollection: string) {
		for (let applyAttempt = 1; applyAttempt <= 3; applyAttempt++) {
			const snapshotResponse = await sendAsAdmin('GET', '/schema/snapshot');

			expect(snapshotResponse.status).toBe(200);

			const { data: fullSnapshot } = await snapshotResponse.json();

			const isKept = (snapshotEntry: { collection: string }) => {
				return snapshotEntry.collection !== droppedCollection;
			};

			const diffResponse = await sendAsAdmin('POST', '/schema/diff', {
				...fullSnapshot,
				collections: fullSnapshot.collections.filter(isKept),
				fields: fullSnapshot.fields.filter(isKept),
				relations: fullSnapshot.relations.filter(isKept),
			});

			expect(diffResponse.status).toBe(200);

			const { data: { hash: schemaHash, diff: fullDiff } } = await diffResponse
				.json();

			const isDropped = (diffEntry: DiffEntry) => !isKept(diffEntry);

			appliedDiff = {
				collections: fullDiff.collections.filter(isDropped),
				fields: fullDiff.fields.filter(isDropped),
				relations: fullDiff.relations.filter(isDropped),
			};

			const applyResponse = await sendAsAdmin('POST', '/schema/apply', {
				hash: schemaHash,
				diff: appliedDiff,
			});

			const applyBody = await applyResponse.text();

			if (applyResponse.status === 400 && applyBody.includes('hash')) {
				continue;
			}

			expect({ status: applyResponse.status, body: applyBody })
				.toEqual({ status: 204, body: '' });

			return;
		}

		throw new Error(
			`The schema moved during each of 3 applies without`
			+ ` ${JSON.stringify(droppedCollection)}`,
		);
	}

	function expectDeletedCollections(
		rowsTable: { collection: string; kind: string }[],
	) {
		expect(appliedDiff?.collections.map(({ collection, diff }) => {
			return { collection, kind: diff[0]?.kind };
		}))
			.toEqual(rowsTable);
	}

	async function expectNoTable(tableName: string) {
		expect(await database.schema.hasTable(tableName)).toBe(false);
	}

	// Bound off each scenario's own steps: the library binds by position. An
	// outline's steps still read `<column>`, which the library fills per example.
	function defineLifecycleFeature(
		stepsFeature: ReturnType<typeof loadFeature>,
	) {
		const lifecycleScenarios = [
			...stepsFeature.scenarios,
			...stepsFeature.scenarioOutlines,
		];

		defineFeature(stepsFeature, (scenario) => {
			for (const { title, steps: scenarioSteps } of lifecycleScenarios) {
				scenario(title, ({ defineStep }) => {
					for (const [stepIndex, { stepText }] of scenarioSteps.entries()) {
						const boundStep = lifecycleSteps.find(([stepMatcher]) => {
							return stepMatcher.test(stepText);
						});

						if (boundStep === undefined) {
							throw new Error(`No step reads ${JSON.stringify(stepText)}`);
						}

						const [stepMatcher, stepCallback] = boundStep;

						if (stepIndex > 0) {
							defineStep(stepMatcher, stepCallback);

							continue;
						}

						// A scenario seeding no pending subscription has no provider,
						// and reads only the writes it makes. An instance a scenario
						// started stops with it: left running, it claims the next
						// scenarios' syncs off the shared queue and sends them to the
						// wrong fake.
						defineStep(stepMatcher, async (...stepArguments: unknown[]) => {
							for (const scenarioInstance of scenarioInstances.splice(0)) {
								await stopSpawnedInstance(scenarioInstance);
							}

							scenarioProviders = [];
							scenarioInstanceUrl = null;
							fakeProviders.receivedWrites.length = 0;
							fakeMailbox.receivedMails.length = 0;

							for (const responseKeyName of RESPONSE_KEY_NAMES) {
								delete scenarioKeys.keysByName[responseKeyName];
							}

							return stepCallback(...stepArguments);
						});
					}
				}, 180_000);
			}
		});
	}

	// The apply drops the sync queue: its feature boots an instance of its own.
	function defineSchemaApplyFeature(schemaApplyFeature: LoadedFeature) {
		const [applyScenario] = schemaApplyFeature.scenarios;

		defineFeature(schemaApplyFeature, (scenario) => {
			scenario(applyScenario!.title, ({ when, then, and }) => {
				when(
					/^the admin applies a snapshot of this instance without (\w+)$/,
					applySnapshotWithout,
				);

				then('the diff deletes these collections:', expectDeletedCollections);
				and(/^table (\w+) no longer exists$/, expectNoTable);
			}, 60_000);
		});
	}

	defineScenarios({
		defineAccessFeature,
		defineLifecycleFeature,
		defineSchemaApplyFeature,
	});
}

function readLogMessage(logLine: string): string {
	try {
		return JSON.parse(logLine).msg ?? logLine;
	}
	catch {
		return logLine;
	}
}

// A body as the fields it carries: Mollie's JSON parsed, Stripe's form decoded
// to the object its brackets nest, each leaf a string as the form sends it.
function comparableWrite(receivedWrite: ReceivedWrite): ReceivedWrite {
	const { path: writePath, body: writeBody } = receivedWrite;

	if (writeBody === null) {
		return receivedWrite;
	}

	if (writePath.startsWith('/v1/')) {
		return {
			...receivedWrite,
			body: typeof writeBody === 'string'
				? decodeStripeForm(writeBody)
				: stringifyLeaves(writeBody) as object,
		};
	}

	return {
		...receivedWrite,
		body: typeof writeBody === 'string'
			? JSON.parse(writeBody)
			: writeBody,
	};
}

function decodeStripeForm(formText: string): object {
	const decodedForm: Record<string, unknown> = {};

	for (const [fieldPath, fieldValue] of new URLSearchParams(formText)) {
		const pathSegments = fieldPath.replaceAll(']', '').split('[');
		let parentNode = decodedForm;

		for (const [segmentIndex, pathSegment] of pathSegments.entries()) {
			const nextSegment = pathSegments[segmentIndex + 1];

			if (nextSegment === undefined) {
				parentNode[pathSegment] = fieldValue;

				continue;
			}

			parentNode[pathSegment] ??= /^\d+$/.test(nextSegment)
				? []
				: {};

			parentNode = parentNode[pathSegment] as Record<string, unknown>;
		}
	}

	return decodedForm;
}

function stringifyLeaves(bodyNode: unknown): unknown {
	if (Array.isArray(bodyNode)) {
		return bodyNode.map(stringifyLeaves);
	}

	if (bodyNode !== null && typeof bodyNode === 'object') {
		return Object.fromEntries(
			Object.entries(bodyNode).map(([fieldName, fieldNode]) => {
				return [fieldName, stringifyLeaves(fieldNode)];
			}),
		);
	}

	return String(bodyNode);
}
