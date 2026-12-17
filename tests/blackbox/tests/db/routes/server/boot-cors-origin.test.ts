import config, { paths } from '@common/config';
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
import { type ChildProcess, spawn } from 'child_process';
import { load as loadYaml } from 'js-yaml';
import { cloneDeep } from 'lodash-es';
import request from 'supertest';
import { afterEach, describe, expect } from 'vitest';

const feature = loadFeature('./tests/db/routes/server/boot-cors-origin.feature');

const STEP_LIBRARY = 'boot-cors-origin.test.ts';

type VariableRow = { variable: string; value: string };
type ErrorsRow = { errors: string };
type RequestResponseRow = { request: string; response: string };

type RequestCell = {
	method: 'GET';
	path: string;
	headers: Record<string, string>;
};

type ResponseCell = {
	code: number;
	headers: Record<string, string | null>;
};

// pino's number for the error level; fatal is above it.
const PINO_ERROR_LEVEL = 50;

// An instance that neither answers its ping nor exits by then is left to the
// step after, which fails on it.
const PING_OR_EXIT_DEADLINE_MS = 30_000;

type SpawnedInstance = {
	process: ChildProcess;
	url: string;
	stdout: string;
	stderr: string;
	closeCode: number | null | undefined;
};

describe.each(vendors)('%s', (vendor) => {
	let spawnedInstance: SpawnedInstance | undefined;

	afterEach(async () => {
		await stopSpawnedInstance(spawnedInstance?.process);
		spawnedInstance = undefined;
	}, 60_000);

	defineFeature(feature, (scenario) => {
		for (const { title } of feature.scenarios) {
			scenario(title, ({ when, then }) => {
				// Resolves once the instance answers its ping, exits, or the deadline
				// passes, whichever comes first.
				when(
					'an instance starts with these variables:',
					async (variables: VariableRow[]) => {
						const env = cloneDeep(config.envs);
						env[vendor].PORT = String(await freePortOfWorker());
						// Not getUrl: under TEST_LOCAL or TEST_NO_CACHE it names the shared
						// instance's port, whose ping would stand in for this one.
						const instanceUrl = `http://127.0.0.1:${env[vendor].PORT}`;
						env[vendor]['PUBLIC_URL'] = instanceUrl;
						env[vendor]['LOG_STYLE'] = 'raw';

						for (const { variable, value } of variables) {
							env[vendor][variable] = value;
						}

						const launchedInstance: SpawnedInstance = {
							process: spawn('node', [paths.cli, 'start'], {
								cwd: paths.cwd,
								env: env[vendor],
							}),
							url: instanceUrl,
							stdout: '',
							stderr: '',
							closeCode: undefined,
						};

						spawnedInstance = launchedInstance;

						launchedInstance.process.stdout!.on('data', (outputChunk) => {
							launchedInstance.stdout += String(outputChunk);
						});

						launchedInstance.process.stderr!.on('data', (outputChunk) => {
							launchedInstance.stderr += String(outputChunk);
						});

						// Not `exit`: that can fire before the last log line is read.
						launchedInstance.process.on('close', (processCloseCode) => {
							launchedInstance.closeCode = processCloseCode;
						});

						const startedAt = Date.now();

						while (
							launchedInstance.closeCode === undefined
							&& Date.now() - startedAt < PING_OR_EXIT_DEADLINE_MS
						) {
							try {
								// A ping left unanswered holds the loop past the deadline otherwise.
								const pingResponse = await fetch(
									`${launchedInstance.url}/server/ping`,
									{ signal: AbortSignal.timeout(5_000) },
								);

								if (pingResponse.ok) {
									return;
								}
							}
							catch {
								// Not listening yet: the loop tries again until the deadline.
							}

							await sleep(200);
						}
					},
				);

				then.optional(
					'it exits with code 1, logging these errors:',
					(errorsRows: ErrorsRow[]) => {
						const exitedInstance = spawnedInstance!;
						const instanceOutput = exitedInstance.stdout + exitedInstance.stderr;

						expect(exitedInstance.closeCode, instanceOutput).toBe(1);

						const loggedErrors = exitedInstance.stdout
							.split('\n')
							.filter((stdoutLine) => stdoutLine.startsWith('{'))
							.map((stdoutLine) => {
								return JSON.parse(stdoutLine) as { level: number; msg: string };
							})
							.filter((logLine) => logLine.level >= PINO_ERROR_LEVEL)
							.map((logLine) => logLine.msg);

						expect(loggedErrors, instanceOutput).toEqual(
							errorsRows.flatMap((errorsRow) => {
								return loadYaml(errorsRow.errors) as string[];
							}),
						);
					},
				);

				then.optional(
					'these requests get these responses:',
					async (requestResponseRows: RequestResponseRow[]) => {
						const queriedInstance = spawnedInstance;

						if (
							queriedInstance === undefined
							|| queriedInstance.closeCode !== undefined
						) {
							throw new Error(
								'The instance is not running: it exited with code '
								+ `${JSON.stringify(queriedInstance?.closeCode)}\n`
								+ `${queriedInstance?.stdout}${queriedInstance?.stderr}`,
							);
						}

						for (const requestResponseRow of requestResponseRows) {
							const requestCell = cellOfKnownKeys<RequestCell>(
								'request',
								loadYaml(requestResponseRow.request),
								['method', 'path', 'headers'],
								STEP_LIBRARY,
							);

							const expectedResponse = responseCellOf<ResponseCell>(
								loadYaml(requestResponseRow.response),
								['code', 'headers'],
								STEP_LIBRARY,
							);

							// The step sends a GET only: another method would be checked as one.
							if (requestCell.method !== 'GET') {
								throw new Error(
									`${STEP_LIBRARY} sends GET requests only, not`
									+ ` ${JSON.stringify(requestCell.method)}`,
								);
							}

							const actualResponse = await request(queriedInstance.url)
								.get(requestCell.path)
								.set(requestCell.headers);

							expect({
								code: actualResponse.statusCode,
								// `~` states an absent header, which supertest leaves undefined.
								headers: Object.fromEntries(
									Object.keys(expectedResponse.headers).map((headerName) => {
										return [headerName, actualResponse.headers[headerName] ?? null];
									}),
								),
							}).toEqual(expectedResponse);
						}
					},
				);
			}, 90_000);
		}
	});
});
