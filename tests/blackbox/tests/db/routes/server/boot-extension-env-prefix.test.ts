import config, { paths, type Env } from '@common/config';
import { defineFeature, loadFeature, responseCellOf } from '@common/cucumber';
import vendors from '@common/get-dbs-to-test';
import { awaitDirectusConnection } from '@utils/await-connection';
import { freePortOfWorker } from '@utils/free-port-of-worker';
import { stopSpawnedInstance } from '@utils/stop-spawned-instance';
import { writeExtensionPackage } from '@utils/write-extension-package';
import axios from 'axios';
import { type ChildProcess, spawn } from 'child_process';
import { load as loadYaml } from 'js-yaml';
import { cloneDeep } from 'lodash-es';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect } from 'vitest';

const feature = loadFeature(
	'./tests/db/routes/server/boot-extension-env-prefix.feature',
);

const STEP_LIBRARY = 'boot-extension-env-prefix.test.ts';

const EXIT_WITHOUT_PING_STEP
	= /^the instance exits with code (\d+), never having answered \/server\/ping$/;

type DeclarationRow = {
	extension: string;
	prefix: string;
	variable: string;
	type: string;
	// An empty cell declares no default; a filled one is read as YAML.
	default?: string;
};

type RequestCell = {
	method: 'GET';
	path: string;
};

type ResponseCell = {
	code: number;
	body: unknown;
};

type LogLine = {
	level: number;
	err?: { message: string };
};

const PINO_ERROR_LEVEL = 50;

/**
 * A bundle declaring its entries in code, as defineEnv stamps them: an
 * endpoint named after the extension answering the variables it declares.
 */
function bundleSourceOf(
	extensionName: string,
	prefix: string,
	vars: Record<string, { type: string; default?: unknown }>,
) {
	const declaredEnv = JSON.stringify({ prefix, vars });

	return `const declaredEnv = ${declaredEnv};

export default {
	format: 'scalabus/1',
	entries: [
		{
			type: 'endpoint',
			name: ${JSON.stringify(extensionName)},
			env: declaredEnv,
			config: (router, { env }) => {
				router.get('/', (_req, res) => {
					res.json({
						data: Object.fromEntries(Object.keys(declaredEnv.vars).map((name) => {
							return [name, env[name]];
						})),
					});
				});
			},
		},
	],
};
`;
}

describe.each(vendors)('%s', (vendor) => {
	let env: Env;
	let instance: ChildProcess | undefined;
	let instanceStdout: string[] = [];
	let instanceClosed: Promise<unknown> = Promise.resolve();
	let extensionsDir: string | undefined;

	function instanceUrl() {
		return `http://127.0.0.1:${env[vendor].PORT}`;
	}

	afterEach(async () => {
		await stopSpawnedInstance(instance);
		instance = undefined;

		if (extensionsDir !== undefined) {
			await rm(extensionsDir, { recursive: true, force: true });
			extensionsDir = undefined;
		}
	});

	const givenDeclarations = async (table: DeclarationRow[]) => {
		env = cloneDeep(config.envs);
		// Raw, so the refusal reads back as the message of one JSON line.
		env[vendor]['LOG_STYLE'] = 'raw';

		extensionsDir = await mkdtemp(join(tmpdir(), 'boot-extension-env-prefix-'));
		const extensionFolders: Record<string, string> = {};

		const extensionNames = [...new Set(table.map((row) => row.extension))];

		for (const extensionName of extensionNames) {
			const rowsOfExtension = table.filter((row) => {
				return row.extension === extensionName;
			});

			const extensionPrefixes = new Set(rowsOfExtension.map((row) => row.prefix));

			if (extensionPrefixes.size !== 1) {
				throw new Error(
					`Extension ${JSON.stringify(extensionName)} names the prefixes`
						+ ` ${JSON.stringify([...extensionPrefixes])}; give it one.`,
				);
			}

			const extensionFolder = join(extensionsDir, 'sources', extensionName);
			await mkdir(extensionFolder, { recursive: true });

			await writeFile(join(extensionFolder, 'package.json'), JSON.stringify({
				name: extensionName,
				version: '0.0.0',
				private: true,
				type: 'module',
				'directus:extension': {
					type: 'bundle',
					path: { app: 'app.mjs', api: 'api.mjs' },
					host: '^10.10.0',
				},
			}));

			await writeFile(
				join(extensionFolder, 'app.mjs'),
				"export default { format: 'scalabus/1', entries: [] };\n",
			);

			await writeFile(
				join(extensionFolder, 'api.mjs'),
				bundleSourceOf(
					extensionName,
					[...extensionPrefixes][0]!,
					Object.fromEntries(rowsOfExtension.map((row) => {
						if (row.default === undefined || row.default === '') {
							return [row.variable, { type: row.type }];
						}

						return [
							row.variable,
							{ type: row.type, default: loadYaml(row.default) },
						];
					})),
				),
			);

			extensionFolders[extensionName] = extensionFolder;
		}

		await writeExtensionPackage(extensionsDir, extensionFolders);
		env[vendor]['PACKAGE_FILE_LOCATION'] = extensionsDir;
	};

	const givenProcessEnv = (table: { variable: string; value: string }[]) => {
		for (const row of table) {
			env[vendor][row.variable] = row.value;
		}
	};

	const startInstance = async () => {
		env[vendor].PORT = String(await freePortOfWorker());
		instanceStdout = [];

		const spawned = spawn('node', [paths.cli, 'start'], {
			cwd: paths.cwd,
			env: env[vendor],
		});

		spawned.stdout?.on('data', (chunk) => instanceStdout.push(String(chunk)));
		instanceClosed = once(spawned, 'close');
		instance = spawned;
	};

	// Polled while the instance runs: the refusal comes before it listens, so a
	// ping that answers means the boot got past it.
	const awaitExitWithoutPing = async (exitCode: string) => {
		const spawned = instance as ChildProcess;
		let answeredPing = false;

		while (spawned.exitCode === null && spawned.signalCode === null) {
			try {
				await axios.get(`${instanceUrl()}/server/ping`);
				answeredPing = true;
				break;
			}
			catch {
				await new Promise((resolve) => setTimeout(resolve, 250));
			}
		}

		expect(answeredPing).toBe(false);
		expect(spawned.exitCode).toBe(Number(exitCode));

		// Its stdout may still hold the refusal after the exit; close drains it.
		await instanceClosed;
	};

	// A blank line in the doc string parts two lines of the error; the lines
	// within a paragraph are one line wrapped.
	const expectLoggedError = (docString: string) => {
		const errorMessages = instanceStdout.join('').split('\n')
			.filter((line) => line.startsWith('{'))
			.map((line) => JSON.parse(line) as LogLine)
			.filter((logLine) => logLine.level === PINO_ERROR_LEVEL)
			.map((logLine) => logLine.err?.message);

		expect(errorMessages).toContain(
			docString.split('\n\n')
				.map((paragraph) => paragraph.split('\n').join(' '))
				.join('\n'),
		);
	};

	const refusedBootTitles = [
		'a variable under a core prefix its prefix is not under ends the boot',
		'a typo under an extension\'s prefix under a core one ends the boot',
		'a typo under a prefix two extensions declare names both',
		'a default on a variable another extension declares without one ends the boot',
	];

	defineFeature(feature, (scenario) => {
		scenario(
			'a prefix under a core one boots and reads its variable',
			({ given, and, when, then }) => {
				given('these extensions declare these variables:', givenDeclarations);
				and('the process env sets these variables:', givenProcessEnv);
				when('an instance starts', startInstance);

				then('the instance answers /server/ping', async () => {
					await awaitDirectusConnection(Number(env[vendor].PORT));
				});

				and(
					'these requests get these responses:',
					async (table: { request: string; response: string }[]) => {
						for (const row of table) {
							const requestCell = loadYaml(row.request) as RequestCell;
							const response = await request(instanceUrl()).get(requestCell.path);

							expect({
								code: response.status,
								body: response.body,
							}).toEqual(responseCellOf<ResponseCell>(
								loadYaml(row.response),
								['code', 'body'],
								STEP_LIBRARY,
							));
						}
					},
				);
			},
			60_000,
		);

		scenario(
			'a variable declared without a default and left unset ends the boot',
			({ given, when, then, and }) => {
				given('these extensions declare these variables:', givenDeclarations);
				when('an instance starts', startInstance);
				then(EXIT_WITHOUT_PING_STEP, awaitExitWithoutPing);
				and('its log holds this error:', expectLoggedError);
			},
			60_000,
		);

		for (const title of refusedBootTitles) {
			scenario(title, ({ given, and, when, then }) => {
				given('these extensions declare these variables:', givenDeclarations);
				and('the process env sets these variables:', givenProcessEnv);
				when('an instance starts', startInstance);
				then(EXIT_WITHOUT_PING_STEP, awaitExitWithoutPing);
				and('its log holds this error:', expectLoggedError);
			}, 60_000);
		}
	});
});
