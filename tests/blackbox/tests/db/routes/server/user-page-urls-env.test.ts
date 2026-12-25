import config, { paths } from '@common/config';
import { defineFeature, loadFeature } from '@common/cucumber';
import vendors from '@common/get-dbs-to-test';
import { awaitDirectusConnection } from '@utils/await-connection';
import { freePortOfWorker } from '@utils/free-port-of-worker';
import { sleep } from '@utils/sleep';
import { stopSpawnedInstance } from '@utils/stop-spawned-instance';
import { type ChildProcess, spawn } from 'child_process';
import { load as loadYaml } from 'js-yaml';
import { cloneDeep } from 'lodash-es';
import { afterEach, describe, expect } from 'vitest';

const feature = loadFeature(
	'./tests/db/routes/server/user-page-urls-env.feature',
);

type VariableRow = { variable: string; value: string };
type UnsetVariableRow = { variable: string };
type ErrorsRow = { errors: string };

// pino's number for the error level; fatal is above it.
const ERROR_LEVEL = 50;

// An instance that neither answers its ping nor exits by then is left to the
// step after, which fails on it.
const START_DEADLINE_MS = 30_000;

type StartedInstance = {
	process: ChildProcess;
	port: number;
	stdout: string;
	stderr: string;
	exitCode: number | null | undefined;
};

describe.each(vendors)('%s', (vendor) => {
	let startedInstance: StartedInstance | undefined;
	// The variables the Given sets, read by the instance the When starts
	let givenRows: VariableRow[] = [];

	afterEach(async () => {
		await stopSpawnedInstance(startedInstance?.process);
		startedInstance = undefined;
		givenRows = [];
	}, 60_000);

	async function startInstance(unsetRows: UnsetVariableRow[]) {
		const instanceEnv = cloneDeep(config.envs);
		const port = await freePortOfWorker();
		instanceEnv[vendor].PORT = String(port);
		instanceEnv[vendor]['PUBLIC_URL'] = `http://127.0.0.1:${port}`;
		instanceEnv[vendor]['LOG_STYLE'] = 'raw';

		for (const { variable, value } of givenRows) {
			instanceEnv[vendor][variable] = value;
		}

		for (const { variable } of unsetRows) {
			delete instanceEnv[vendor][variable];
		}

		const instance: StartedInstance = {
			process: spawn('node', [paths.cli, 'start'], {
				cwd: paths.cwd,
				env: instanceEnv[vendor],
			}),
			port,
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
				const ping = await fetch(`http://127.0.0.1:${port}/server/ping`);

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
			scenario(title, ({ given, when, then }) => {
				given.optional(
					'the instance sets these variables:',
					(table: VariableRow[]) => {
						givenRows = table;
					},
				);

				when.optional(
					'an instance starts',
					async () => {
						await startInstance([]);
					},
				);

				when.optional(
					'an instance starts with these variables unset:',
					async (table: UnsetVariableRow[]) => {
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

				then.optional('the instance answers /server/ping', async () => {
					await awaitDirectusConnection(startedInstance!.port);
				});
			}, 60_000);
		}
	});
});
