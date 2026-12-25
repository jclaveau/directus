import config, { paths } from '@common/config';
import { defineFeature, loadFeature, messageOfDocString } from '@common/cucumber';
import vendors from '@common/get-dbs-to-test';
import { spawn } from 'child_process';
import { load as loadYaml } from 'js-yaml';
import knex, { type Knex } from 'knex';
import { afterAll, beforeAll, describe, expect } from 'vitest';

const feature = loadFeature('./tests/db/app/account-migration.feature');

const IDENTITIES_MIGRATION = '20261127A';
// Created once, then copied for each scenario
const LATEST_DATABASE = 'account_migration_latest';
const FORMER_DATABASE = 'account_migration_former';
const SCENARIO_DATABASE = 'account_migration_scenario';

const DROP_DATABASE = 'DROP DATABASE IF EXISTS ?? WITH (FORCE)';

// The accounts and rules the bootstrap writes, emptied so that a scenario
// states every row its tables hold
const EMPTIED_TABLES = [
	'directus_sessions',
	'directus_permissions',
	'directus_access',
	'directus_users',
	'directus_fields',
	'directus_relations',
];

type TableRow = Record<string, unknown>;
type RowsByTable = Record<string, TableRow[]>;
type MigrationRun = { exitCode: number | null; output: string };

// TODO(#610): the migration writes no index MariaDB takes
describe.runIf(vendors.includes('postgres'))('postgres', () => {
	const vendor = 'postgres';
	const maintenance = knex(config.knexConfig[vendor]);

	function connectTo(databaseName: string): Knex {
		return knex({
			...config.knexConfig[vendor],
			connection: {
				...config.knexConfig[vendor].connection as Knex.PgConnectionConfig,
				database: databaseName,
			},
		});
	}

	async function copyDatabase(databaseName: string, templateName: string) {
		await maintenance.raw(DROP_DATABASE, [databaseName]);

		// A template takes no other backend: those of an ended command are
		// terminated, and none may start before the copy
		await maintenance.raw(
			'ALTER DATABASE ?? ALLOW_CONNECTIONS false',
			[templateName],
		);

		await maintenance.raw(
			`SELECT pg_terminate_backend(pid) FROM pg_stat_activity
			WHERE datname = ?`,
			[templateName],
		);

		await maintenance.raw(
			'CREATE DATABASE ?? TEMPLATE ??',
			[databaseName, templateName],
		);
	}

	/** Its own process: the shell the command is for, not an in-process call */
	function runCommand(
		databaseName: string,
		commandArguments: string[],
	): Promise<MigrationRun> {
		return new Promise((resolve, reject) => {
			const cli = spawn('node', [paths.cli, ...commandArguments], {
				cwd: paths.cwd,
				env: {
					...config.envs[vendor],
					DB_DATABASE: databaseName,
					LOG_LEVEL: 'error',
					LOG_STYLE: 'raw',
					AUTH_PROVIDERS: 'staff,google',
					AUTH_STAFF_DRIVER: 'local',
					AUTH_GOOGLE_DRIVER: 'openid',
				},
			});

			let output = '';

			for (const stream of [cli.stdout, cli.stderr]) {
				stream.on('data', (chunk) => (output += String(chunk)));
			}

			cli.on('error', reject);
			cli.on('close', (exitCode) => resolve({ exitCode, output }));
		});
	}

	async function runSuccessfully(databaseName: string, commandArguments: string[]) {
		const { exitCode, output } = await runCommand(databaseName, commandArguments);

		expect(output).toEqual('');
		expect(exitCode).toEqual(0);
	}

	/** `migrate:down` reverts one migration: the later ones go first */
	async function revertLaterMigrations(databaseName: string) {
		const database = connectTo(databaseName);

		const laterMigrations = await database('directus_migrations')
			.where('version', '>', IDENTITIES_MIGRATION)
			.count({ total: '*' })
			.first()
			.finally(() => database.destroy());

		for (let left = Number(laterMigrations?.['total']); left > 0; left--) {
			await runSuccessfully(databaseName, ['database', 'migrate:down']);
		}
	}

	beforeAll(async () => {
		await maintenance.raw(DROP_DATABASE, [LATEST_DATABASE]);
		await maintenance.raw('CREATE DATABASE ??', [LATEST_DATABASE]);
		await runSuccessfully(LATEST_DATABASE, ['bootstrap']);

		const latestDatabase = connectTo(LATEST_DATABASE);

		for (const emptiedTable of EMPTIED_TABLES) {
			await latestDatabase(emptiedTable).delete();
		}

		await latestDatabase.destroy();

		// A revert takes the migrations above off first
		await revertLaterMigrations(LATEST_DATABASE);
		await copyDatabase(FORMER_DATABASE, LATEST_DATABASE);
		await runSuccessfully(FORMER_DATABASE, ['database', 'migrate:down']);
	}, 120_000);

	afterAll(async () => {
		for (const databaseName of [
			SCENARIO_DATABASE,
			FORMER_DATABASE,
			LATEST_DATABASE,
		]) {
			await maintenance.raw(DROP_DATABASE, [databaseName]);
		}

		await maintenance.destroy();
	});

	async function insertRows(database: Knex, rowsByTable: RowsByTable) {
		const namedPolicies = new Set((rowsByTable['directus_permissions'] ?? [])
			.map(({ policy }) => policy));

		for (const policy of namedPolicies) {
			await database('directus_policies')
				.insert({ id: policy, name: policy })
				.onConflict('id')
				.ignore();
		}

		for (const [tableName, tableRows] of Object.entries(rowsByTable)) {
			for (const tableRow of tableRows) {
				await database(tableName).insert(Object.fromEntries(
					Object.entries(tableRow).map(([column, value]) => {
						return [
							column,
							typeof value === 'object' && value !== null
							&& !(value instanceof Date)
								? JSON.stringify(value)
								: value,
						];
					}),
				));
			}
		}
	}

	/** Every row of a table, a session with the login its identity stands for */
	function readTable(database: Knex, tableName: string): Promise<TableRow[]> {
		if (tableName !== 'directus_sessions') {
			return database(tableName).select('*');
		}

		return database('directus_sessions')
			.leftJoin(
				{ login: 'directus_user_identities' },
				'login.id',
				'directus_sessions.identity',
			)
			.select('token', {
				login_kind: 'login.kind',
				login_value: 'login.value',
			});
	}

	async function expectRows(database: Knex, rowsByTable: RowsByTable) {
		for (const [tableName, expectedRows] of Object.entries(rowsByTable)) {
			const columns = Object.keys(expectedRows[0]!);

			const storedRows = (await readTable(database, tableName)).map((storedRow) => {
				return Object.fromEntries(columns.map((column) => {
					return [column, storedRow[column]];
				}));
			});

			expect(storedRows, tableName).toHaveLength(expectedRows.length);

			expect(storedRows, tableName)
				.toEqual(expect.arrayContaining(expectedRows));
		}
	}

	defineFeature(feature, (scenario) => {
		for (const { title } of feature.scenarios) {
			scenario(title, ({ given, when, then }) => {
				const idsByName = new Map<string, string>();

				const readText = (cellText: string) => {
					return cellText
						.replaceAll('<128 x>', 'x'.repeat(128))
						.replaceAll(/<([\w-]+)>/g, (_match, idName: string) => {
							if (!idsByName.has(idName)) {
								const idRank = String(idsByName.size + 1).padStart(12, '0');

								idsByName.set(idName, `00000000-0000-4000-8000-${idRank}`);
							}

							return idsByName.get(idName)!;
						});
				};

				const readRows = (cellText: string) => {
					return loadYaml(readText(cellText)) as RowsByTable;
				};

				const expectMigrated = async (
					commandName: string,
					table: { before: string; after: string }[],
				) => {
					const database = connectTo(SCENARIO_DATABASE);

					try {
						const expectedByTable: RowsByTable = {};

						for (const { before, after } of table) {
							await insertRows(database, readRows(before));

							for (const [tableName, rows] of Object.entries(readRows(after))) {
								(expectedByTable[tableName] ??= []).push(...rows);
							}
						}

						await runSuccessfully(SCENARIO_DATABASE, ['database', commandName]);
						await expectRows(database, expectedByTable);
					}
					finally {
						await database.destroy();
					}
				};

				const expectRefused = async (
					commandName: string,
					table: { rows: string; error: string }[],
				) => {
					for (const { rows, error } of table) {
						const database = connectTo(SCENARIO_DATABASE);
						const rowsByTable = readRows(rows);

						try {
							await insertRows(database, rowsByTable);

							const { exitCode, output } = await runCommand(
								SCENARIO_DATABASE,
								['database', commandName],
							);

							const loggedErrors = output.trim().split('\n')
								.map((logLine) => JSON.parse(logLine).err.message);

							expect(loggedErrors)
								.toEqual([messageOfDocString(readText(error.trim()))]);

							expect(exitCode).toEqual(1);

							// Refused whole: the rows are as they were
							await expectRows(database, rowsByTable);

							for (const emptiedTable of EMPTIED_TABLES) {
								await database(emptiedTable).delete();
							}
						}
						finally {
							await database.destroy();
						}
					}
				};

				given.optional(
					'a database migrated up to the release before identities',
					() => copyDatabase(SCENARIO_DATABASE, FORMER_DATABASE),
				);

				given.optional(
					'a database migrated up to the identities',
					() => copyDatabase(SCENARIO_DATABASE, LATEST_DATABASE),
				);

				when.optional(
					'these rows are migrated to the latest:',
					(table) => expectMigrated('migrate:latest', table),
				);

				when.optional(
					'these rows are reverted to the release before identities:',
					(table) => expectMigrated('migrate:down', table),
				);

				then.optional(
					'each of these rows is refused by a migration to the latest:',
					(table) => expectRefused('migrate:latest', table),
				);

				then.optional(
					'each of these rows is refused by a revert to the release before:',
					(table) => expectRefused('migrate:down', table),
				);
			}, 60_000);
		}
	});
});
