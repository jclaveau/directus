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
import { type ChildProcess, spawn } from 'child_process';
import { load as loadYaml } from 'js-yaml';
import { cloneDeep } from 'lodash-es';
import request from 'supertest';
import { afterEach, describe, expect } from 'vitest';

const feature = loadFeature('./tests/db/routes/auth/email-provider-env.feature');

type VariableRow = { variable: string; value: string };
type ErrorsRow = { errors: string };
type Row = { request: string; response: string };

type RequestCell = {
	method: 'GET' | 'POST';
	path: string;
	payload?: object;
};

type ResponseCell = { code?: number; body?: unknown };

const REQUEST_CELL_KEYS = ['method', 'path', 'payload'] as const;
const RESPONSE_CELL_KEYS = ['code', 'body'] as const;

// pino's number for the error level; fatal is above it.
const ERROR_LEVEL = 50;

// An instance that neither answers its ping nor exits by then is left to the
// step after, which fails on it.
const START_DEADLINE_MS = 30_000;

type StartedInstance = {
	process: ChildProcess;
	url: string;
	stdout: string;
	stderr: string;
	exitCode: number | null | undefined;
};

describe.each(vendors)('%s', (vendor) => {
	let startedInstance: StartedInstance | undefined;

	afterEach(async () => {
		await stopSpawnedInstance(startedInstance?.process);
		startedInstance = undefined;
	}, 60_000);

	async function startInstance(variables: VariableRow[]) {
		const env = cloneDeep(config.envs);
		const port = await freePortOfWorker();
		env[vendor].PORT = String(port);
		env[vendor]['PUBLIC_URL'] = getUrl(vendor, env);
		env[vendor]['LOG_STYLE'] = 'raw';

		for (const { variable, value } of variables) {
			env[vendor][variable] = value;
		}

		const instance: StartedInstance = {
			process: spawn('node', [paths.cli, 'start'], {
				cwd: paths.cwd,
				env: env[vendor],
			}),
			url: getUrl(vendor, env),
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
			scenario(title, ({ when, then }) => {
				when(
					'an instance starts with these variables:',
					async (table: VariableRow[]) => {
						await startInstance(table);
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
