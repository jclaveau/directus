import config, { getUrl, paths } from '@common/config';
import {
	cellOfKnownKeys,
	defineFeature,
	loadFeature,
	responseCellOf,
} from '@common/cucumber';
import vendors from '@common/get-dbs-to-test';
import { freePortOfWorker } from '@utils/free-port-of-worker';
import { sleep } from '@utils/sleep';
import { stopSpawnedInstance } from '@utils/stop-spawned-instance';
import { USER } from '@common/variables';
import { writeExtensionPackage } from '@utils/write-extension-package';
import { type ChildProcess, spawn } from 'child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { load as loadYaml } from 'js-yaml';
import { cloneDeep } from 'lodash-es';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect } from 'vitest';

const feature = loadFeature('./tests/db/routes/auth/email-provider-env.feature');

type VariableRow = { variable: string; value: string };
type SettingsRow = Record<string, string>;
type ErrorsRow = { errors: string };
type WarningsRow = { warnings: string };
type Row = { request: string; response: string };

type RequestCell = {
	method: 'GET' | 'PATCH' | 'POST';
	path: string;
	payload?: object;
};

type ResponseCell = { code?: number; body?: unknown };

const REQUEST_CELL_KEYS = ['method', 'path', 'payload'] as const;
const RESPONSE_CELL_KEYS = ['code', 'body'] as const;

// pino's number for the error level; fatal is above it.
const ERROR_LEVEL = 50;
const WARN_LEVEL = 40;

// The time a warning gets to reach the instance's stdout
const LOG_DEADLINE_MS = 5_000;

// An instance that neither answers its ping nor exits by then is left to the
// step after, which fails on it.
const START_DEADLINE_MS = 30_000;

const LDAP_PRESET_BUNDLE_DIRECTORY = join(
	paths.cwd,
	'extensions',
	'ldap-preset-probe',
);

const CORE_EXTENSIONS_DIRECTORY = join(
	paths.cwd,
	'..',
	'..',
	'packages',
	'core-extensions',
);

const PRESETS_BUNDLE_DIRECTORY = join(
	CORE_EXTENSIONS_DIRECTORY,
	'auth-provider-presets',
);

// The package names of the bundles the Docker image ships.
const IMAGE_BUNDLES_FILE = join(
	CORE_EXTENSIONS_DIRECTORY,
	'image-bundles.json',
);

type StartedInstance = {
	process: ChildProcess;
	url: string;
	stdout: string;
	stderr: string;
	exitCode: number | null | undefined;
};

describe.each(vendors)('%s', (vendor) => {
	let startedInstance: StartedInstance | undefined;
	let foundPublicRegistration: unknown;
	let packageDirectory: string | undefined;
	// The length of the instance's stdout before the step a Then reads after
	let stdoutOffset = 0;

	beforeAll(async () => {
		const response = await request(getUrl(vendor))
			.get('/settings')
			.query({ fields: 'public_registration' })
			.set('Authorization', `Bearer ${USER.ADMIN.TOKEN}`);

		expect(response.statusCode).toEqual(200);

		foundPublicRegistration = response.body.data.public_registration;
	});

	afterAll(async () => {
		const response = await request(getUrl(vendor))
			.patch('/settings')
			.send({ public_registration: foundPublicRegistration })
			.set('Authorization', `Bearer ${USER.ADMIN.TOKEN}`);

		expect(response.statusCode).toEqual(200);
	});

	afterEach(async () => {
		await stopSpawnedInstance(startedInstance?.process);
		startedInstance = undefined;

		if (packageDirectory !== undefined) {
			await rm(packageDirectory, { recursive: true, force: true });
			packageDirectory = undefined;
		}
	}, 60_000);

	async function startInstance(variables: VariableRow[]) {
		const env = cloneDeep(config.envs);
		const port = await freePortOfWorker();
		// Not `getUrl`: under TEST_LOCAL or TEST_NO_CACHE it names a shared server.
		const spawnedUrl = `http://127.0.0.1:${port}`;
		env[vendor].PORT = String(port);
		env[vendor]['PUBLIC_URL'] = spawnedUrl;
		env[vendor]['LOG_STYLE'] = 'raw';

		if (packageDirectory !== undefined) {
			env[vendor]['PACKAGE_FILE_LOCATION'] = packageDirectory;
		}

		for (const { variable, value } of variables) {
			env[vendor][variable] = value;
		}

		const instance: StartedInstance = {
			process: spawn('node', [paths.cli, 'start'], {
				cwd: paths.cwd,
				env: env[vendor],
			}),
			url: spawnedUrl,
			stdout: '',
			stderr: '',
			exitCode: undefined,
		};

		startedInstance = instance;

		instance.process.stdout!.on('data', (chunk) => {
			instance.stdout += String(chunk);
		});

		instance.process.stderr!.on('data', (chunk) => {
			instance.stderr += String(chunk);
		});

		// Not `exit`: that can fire before the last log line is read.
		instance.process.on('close', (code) => {
			instance.exitCode = code;
		});

		const startedAt = Date.now();

		while (
			instance.exitCode === undefined
			&& Date.now() - startedAt < START_DEADLINE_MS
		) {
			try {
				const ping = await fetch(`${instance.url}/server/ping`);

				if (ping.ok) {
					return;
				}
			}
			catch {
				// Not listening yet: the loop tries again until the deadline.
			}

			await sleep(200);
		}
	}

	defineFeature(feature, (scenario) => {
		for (const { title } of feature.scenarios) {
			scenario(title, ({ given, and, when, then }) => {
				given.optional(
					'these requests are sent:',
					async (table: Row[]) => {
						for (const row of table) {
							const requestCell = cellOfKnownKeys<RequestCell>(
								'request',
								loadYaml(row.request),
								REQUEST_CELL_KEYS,
								'email-provider-env.test.ts',
							);

							const expectedResponse = responseCellOf<ResponseCell>(
								loadYaml(row.response),
								RESPONSE_CELL_KEYS,
								'email-provider-env.test.ts',
							);

							if (requestCell.method !== 'PATCH') {
								throw new Error(
									'A Given request is a PATCH, not '
									+ `${JSON.stringify(requestCell.method)}.`,
								);
							}

							const response = await request(getUrl(vendor))
								.patch(requestCell.path)
								.send(requestCell.payload)
								.set('Authorization', `Bearer ${USER.ADMIN.TOKEN}`);

							expect({
								code: response.statusCode,
								body: response.body,
							}).toMatchObject(expectedResponse);
						}
					},
				);

				given.optional('the presets bundle is installed', async () => {
					packageDirectory = await mkdtemp(
						join(tmpdir(), 'email-provider-env-'),
					);

					await writeExtensionPackage(packageDirectory, {
						'@scalabus/auth-provider-presets': PRESETS_BUNDLE_DIRECTORY,
					});
				});

				given.optional('no protocol bundle is installed', async () => {
					packageDirectory = await mkdtemp(
						join(tmpdir(), 'email-provider-env-'),
					);

					await writeExtensionPackage(
						packageDirectory,
						{},
						{ withProtocolBundles: false },
					);
				});

				given.optional(
					'no protocol bundle is installed besides the image\'s',
					async () => {
						packageDirectory = await mkdtemp(
							join(tmpdir(), 'email-provider-env-'),
						);

						const imageBundleNames = JSON.parse(
							await readFile(IMAGE_BUNDLES_FILE, 'utf8'),
						) as string[];

						// A package `@scalabus/<folder>` is built from its folder.
						await writeExtensionPackage(
							packageDirectory,
							Object.fromEntries(
								imageBundleNames.map((bundleName) => {
									return [
										bundleName,
										join(
											CORE_EXTENSIONS_DIRECTORY,
											bundleName.replace('@scalabus/', ''),
										),
									];
								}),
							),
							{ withProtocolBundles: false },
						);
					},
				);

				given.optional('the ldap preset bundle is installed', async () => {
					packageDirectory = await mkdtemp(
						join(tmpdir(), 'email-provider-env-'),
					);

					await writeExtensionPackage(packageDirectory, {
						'ldap-preset-probe': LDAP_PRESET_BUNDLE_DIRECTORY,
					});
				});

				given.optional(
					/^a preset bundle brings the preset "([^"]+)":$/,
					async (presetName: string, table: VariableRow[]) => {
						packageDirectory = await mkdtemp(
							join(tmpdir(), 'email-provider-env-'),
						);

						const bundleDirectory = join(packageDirectory, 'preset-bundle');
						await mkdir(bundleDirectory);

						const bundleEntries = [
							{
								type: 'auth-provider-preset',
								name: presetName,
								// A value cell reads as YAML: 'false' a string, false a boolean
								config: Object.fromEntries(
									table.map(({ variable, value }) => {
										return [variable, loadYaml(value)];
									}),
								),
							},
						];

						await writeFile(
							join(bundleDirectory, 'package.json'),
							JSON.stringify({
								name: 'preset-probe',
								version: '0.0.0',
								private: true,
								type: 'module',
								'directus:extension': {
									type: 'bundle',
									path: { app: 'app.mjs', api: 'api.mjs' },
									host: '^10.10.0',
								},
							}),
						);

						await writeFile(
							join(bundleDirectory, 'api.mjs'),
							`export default ${JSON.stringify({
								format: 'scalabus/1',
								entries: bundleEntries,
							})};\n`,
						);

						await writeFile(
							join(bundleDirectory, 'app.mjs'),
							'export default { format: \'scalabus/1\', entries: [] };\n',
						);

						await writeExtensionPackage(packageDirectory, {
							'preset-probe': bundleDirectory,
						});
					},
				);

				and.optional(
					'these directus_settings rows:',
					async (table: SettingsRow[]) => {
						for (const { id, ...settingsCells } of table) {
							if (id !== '1') {
								throw new Error(
									'A directus_settings row has the id 1, not'
										+ ` ${JSON.stringify(id)}.`,
								);
							}

							const response = await request(getUrl(vendor))
								.patch('/settings')
								.send(Object.fromEntries(
									Object.entries(settingsCells).map(([field, value]) => {
										return [field, loadYaml(value)];
									}),
								))
								.set('Authorization', `Bearer ${USER.ADMIN.TOKEN}`);

							expect(response.statusCode).toEqual(200);
						}
					},
				);

				when(
					'an instance starts with these variables:',
					async (table: VariableRow[]) => {
						await startInstance(table);
					},
				);

				and.optional(
					/^the callback of the provider "([^"]+)" gets a cookie it cannot verify$/,
					async (providerName: string) => {
						const instance = startedInstance!;
						stdoutOffset = instance.stdout.length;

						const response = await request(instance.url)
							.get(`/auth/login/${providerName}/callback`)
							.set('Cookie', 'unverifiable=not-a-token');

						expect(response.statusCode, instance.stdout).toEqual(302);
					},
				);

				then.optional(
					'the instance logs these warnings:',
					async (table: WarningsRow[]) => {
						const instance = startedInstance!;

						const expectedWarnings = table.flatMap((row) => {
							return loadYaml(row.warnings) as string[];
						});

						const readWarnings = () => {
							return instance.stdout
								.slice(stdoutOffset)
								.split('\n')
								.filter((line) => line.startsWith('{'))
								.map((line) => JSON.parse(line) as { level: number; msg: string })
								.filter((logLine) => logLine.level === WARN_LEVEL)
								.map((logLine) => logLine.msg);
						};

						const startedAt = Date.now();

						while (
							readWarnings().length < expectedWarnings.length
							&& Date.now() - startedAt < LOG_DEADLINE_MS
						) {
							await sleep(100);
						}

						expect(readWarnings(), instance.stdout).toEqual(expectedWarnings);
					},
				);

				then.optional(
					'it exits with code 1, logging these errors:',
					(table: ErrorsRow[]) => {
						const exitedInstance = startedInstance!;
						const output = exitedInstance.stdout + exitedInstance.stderr;

						expect(exitedInstance.exitCode, output).toBe(1);

						const loggedErrors = exitedInstance.stdout
							.split('\n')
							.filter((line) => line.startsWith('{'))
							.map((line) => JSON.parse(line) as { level: number; msg: string })
							.filter((logLine) => logLine.level >= ERROR_LEVEL)
							.map((logLine) => logLine.msg);

						expect(loggedErrors, output).toEqual(
							table.flatMap((row) => loadYaml(row.errors) as string[]),
						);
					},
				);

				then.optional(
					'these requests get these responses:',
					async (table: Row[]) => {
						const instance = startedInstance!;
						const output = instance.stdout + instance.stderr;

						expect(instance.exitCode, output).toBeUndefined();

						for (const row of table) {
							const requestCell = cellOfKnownKeys<RequestCell>(
								'request',
								loadYaml(row.request),
								REQUEST_CELL_KEYS,
								'email-provider-env.test.ts',
							);

							const expectedResponse = responseCellOf<ResponseCell>(
								loadYaml(row.response),
								RESPONSE_CELL_KEYS,
								'email-provider-env.test.ts',
							);

							if (requestCell.method === 'PATCH') {
								throw new Error('A Then request is a GET or a POST, not "PATCH".');
							}

							const pendingRequest = requestCell.method === 'GET'
								? request(instance.url).get(requestCell.path)
								: request(instance.url).post(requestCell.path);

							const response = requestCell.payload === undefined
								? await pendingRequest
								: await pendingRequest.send(requestCell.payload);

							expect({
								code: response.statusCode,
								body: response.body,
							}).toMatchObject(expectedResponse);
						}
					},
				);
			}, 90_000);
		}
	});
});
