import config, { paths } from '@common/config';
import {
	cellOfKnownKeys,
	defineFeature,
	loadFeature,
	responseCellOf,
} from '@common/cucumber';
import vendors from '@common/get-dbs-to-test';
import { bindTableRowsSteps, insertTableRows } from '@common/table-rows';
import { freePortOfWorker } from '@utils/free-port-of-worker';
import { sleep } from '@utils/sleep';
import { stopSpawnedInstance } from '@utils/stop-spawned-instance';
import argon2 from 'argon2';
import { type ChildProcess, spawn } from 'child_process';
import { randomUUID } from 'crypto';
import { load as loadYaml } from 'js-yaml';
import { cloneDeep } from 'lodash-es';
import request from 'supertest';
import { afterEach, beforeAll, describe, expect } from 'vitest';
import { WebSocket } from 'ws';
import { type ScenarioKeys, withKeys } from '../system/spawned-write-steps';

const feature = loadFeature('./tests/db/routes/auth/auth-rate-limit.feature');

type VariableRow = { variable: string; value: string };
type Row = { request: string; response: string };
type FrameRow = { sent: string; received: string };

type RequestCell = {
	as?: string;
	method: 'GET' | 'POST';
	path: string;
	payload?: object;
	cookies?: { 'saml flow'?: unknown };
};

type ResponseCell = { code?: number; headers?: object; body?: unknown };

const REQUEST_CELL_KEYS = [
	'as',
	'method',
	'path',
	'payload',
	'cookies',
] as const;

const RESPONSE_CELL_KEYS = ['code', 'headers', 'body'] as const;

// Long enough for a frame the API answers after a login's password check.
const FRAME_WAIT_MS = 20_000;
const FRAME_SETTLE_MS = 500;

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
	let openSocket: WebSocket | undefined;
	let firstPasswordHash: string;

	beforeAll(async () => {
		firstPasswordHash = await argon2.hash('first-password');
	});

	afterEach(async () => {
		openSocket?.terminate();
		openSocket = undefined;
		await stopSpawnedInstance(startedInstance?.process);
		startedInstance = undefined;
	}, 60_000);

	async function startInstance(variables: VariableRow[]) {
		const env = cloneDeep(config.envs);
		const port = await freePortOfWorker();
		// Not `getUrl`: under TEST_LOCAL or TEST_NO_CACHE it names a shared server.
		const spawnedUrl = `http://127.0.0.1:${port}`;
		env[vendor].PORT = String(port);
		env[vendor]['PUBLIC_URL'] = spawnedUrl;
		env[vendor]['LOG_STYLE'] = 'raw';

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

	/**
	 * The flow cookie and RelayState a SAML register start gives, so the ACS
	 * reads that register's flow from the request
	 */
	async function startSamlRegister(cookieCell: object) {
		const cookieNames = Object.keys(cookieCell);

		if (
			cookieNames.length !== 1
			|| (cookieCell as { 'saml flow'?: unknown })['saml flow'] !== 'register'
		) {
			throw new Error(
				`Unknown cookies cell ${JSON.stringify(cookieCell)} in`
				+ ' auth-rate-limit.test.ts (known: "saml flow: register")',
			);
		}

		const samlStart = await request(startedInstance!.url)
			.get('/users/register/saml')
			.query({ redirect: '/admin/login' })
			.expect(302);

		const flowCookie = samlStart
			.get('Set-Cookie')!
			.find((cookie) => cookie.startsWith('saml.saml.register='))!
			.split(';')[0]!;

		const relayState = new URL(String(samlStart.headers['location']))
			.searchParams
			.get('RelayState');

		return { flowCookie, relayState };
	}

	defineFeature(feature, (scenario) => {
		for (const { title } of feature.scenarios) {
			scenario(title, ({ given, when, then }) => {
				const scenarioKeys: ScenarioKeys = {
					run: randomUUID(),
					keysByName: {},
					knownKeys: () => {
						return { 'first-password-hash': firstPasswordHash };
					},
				};

				bindTableRowsSteps(given, feature, title, (tableName, tableRows) => {
					return insertTableRows(vendor, tableName, tableRows.map((tableRow) => {
						return Object.fromEntries(Object.entries(tableRow)
							.map(([columnName, cellValue]) => {
								return [columnName, withKeys(cellValue, scenarioKeys)];
							}));
					}));
				});

				when(
					'an instance starts with these variables:',
					async (table: VariableRow[]) => {
						await startInstance(table);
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
								loadYaml(withKeys(row.request, scenarioKeys)),
								REQUEST_CELL_KEYS,
								'auth-rate-limit.test.ts',
							);

							const expectedResponse = responseCellOf<ResponseCell>(
								loadYaml(withKeys(row.response, scenarioKeys).replaceAll(
									'$USER_LOGIN_URL',
									config.envs[vendor]['USER_LOGIN_URL'],
								)),
								RESPONSE_CELL_KEYS,
								'auth-rate-limit.test.ts',
							);

							const pendingRequest = requestCell.method === 'GET'
								? request(instance.url).get(requestCell.path)
								: request(instance.url).post(requestCell.path);

							if (requestCell.as !== undefined) {
								pendingRequest.set('Authorization', `Bearer ${requestCell.as}`);
							}

							// A saml flow posts no SAMLResponse: the ACS refuses the
							// answer once it has read the flow
							if (requestCell.cookies !== undefined) {
								const { flowCookie, relayState } = await startSamlRegister(
									requestCell.cookies,
								);

								pendingRequest.set('Cookie', flowCookie);

								requestCell.payload = {
									...requestCell.payload,
									RelayState: relayState,
								};
							}

							const response = requestCell.payload === undefined
								? await pendingRequest
								: await pendingRequest.send(requestCell.payload);

							expect({
								code: response.statusCode,
								headers: response.headers,
								body: response.body,
							}, `${requestCell.method} ${requestCell.path}`)
								.toMatchObject(expectedResponse);
						}
					},
				);

				then.optional(
					'the socket exchanges these frames:',
					async (table: FrameRow[]) => {
						const instance = startedInstance!;
						const output = instance.stdout + instance.stderr;

						expect(instance.exitCode, output).toBeUndefined();

						const receivedFrames: unknown[] = [];
						const socketUrl = `${instance.url.replace(/^http/, 'ws')}/websocket`;
						openSocket = new WebSocket(socketUrl);

						openSocket.on('message', (frameData) => {
							receivedFrames.push(JSON.parse(frameData.toString()));
						});

						openSocket.on('close', (code, reason) => {
							receivedFrames.push({ close: code, reason: reason.toString() });
						});

						await new Promise((resolve, reject) => {
							openSocket!.once('open', resolve);
							openSocket!.once('error', reject);
						});

						for (const { sent, received } of table) {
							const sentFrame = loadYaml(withKeys(sent, scenarioKeys));

							const expectedFrames = loadYaml(
								withKeys(received, scenarioKeys),
							) as unknown[];

							const startIndex = receivedFrames.length;
							const deadlineMs = Date.now() + FRAME_WAIT_MS;
							openSocket.send(JSON.stringify(sentFrame));

							// Every frame a row expects, or the close, ends the wait.
							while (
								receivedFrames.length - startIndex < expectedFrames.length
								&& openSocket.readyState !== WebSocket.CLOSED
								&& Date.now() < deadlineMs
							) {
								await sleep(10);
							}

							// A frame or a close past the expected ones shows up in the compare
							await sleep(FRAME_SETTLE_MS);

							expect(receivedFrames.slice(startIndex), sent)
								.toEqual(expectedFrames);
						}
					},
				);
			}, 90_000);
		}
	});
});
