import config, { getUrl, paths } from '@common/config';
import {
	cellOfKnownKeys,
	defineFeature,
	loadFeature,
	rememberedText,
	responseCellOf,
} from '@common/cucumber';
import vendors, { type Vendor } from '@common/get-dbs-to-test';
import {
	auditEnvForFeature,
	defineStatementCountsStep,
	warmUpAuditedInstance,
} from '@common/query-audit-steps';
import { bindTableRowsSteps, insertTableRows } from '@common/table-rows';
import { USER } from '@common/variables';
import { awaitDirectusConnection } from '@utils/await-connection';
import { stopSpawnedInstance } from '@utils/stop-spawned-instance';
import { type ChildProcess, spawn } from 'child_process';
import { randomUUID } from 'crypto';
import { freePortOfWorker } from '@utils/free-port-of-worker';
import { load as loadYaml } from 'js-yaml';
import { cloneDeep } from 'lodash-es';
import request, { type Response } from 'supertest';
import { afterAll, beforeAll, describe, expect } from 'vitest';
import { sessionTokenOf, yamlSchemaFor } from './singular-write-steps';

type RequestCell = {
	as?: string;
	method: 'DELETE' | 'GET' | 'HEAD' | 'PATCH' | 'POST';
	path: string;
	query?: Record<string, string>;
	headers?: Record<string, string>;
	upload_metadata?: Record<string, string>;
	payload?: unknown;
	body?: string;
	remember?: string;
	remember_headers?: Record<string, string>;
	remember_session?: string;
	eventually?: boolean;
};

type ResponseCell = {
	code?: number;
	body?: unknown;
	text?: string;
	headers?: Record<string, string | string[] | null>;
};

const REQUEST_CELL_KEYS = [
	'as',
	'method',
	'path',
	'query',
	'headers',
	'upload_metadata',
	'payload',
	'body',
	'remember',
	'remember_headers',
	'remember_session',
	'eventually',
] as const satisfies readonly (keyof RequestCell)[];

const RESPONSE_CELL_KEYS = [
	'code',
	'body',
	'text',
	'headers',
] as const satisfies readonly (keyof ResponseCell)[];

type Row = { request: string; response: string };

export type ScenarioKeys = {
	run: string;
	keysByName: Record<string, string>;
	knownKeys?: () => Record<string, string>;
};

type SpawnedFeatureOptions = {
	envOverrides: Record<string, string>;
	beforeFeature?: (vendor: Vendor, instanceUrl: string) => Promise<void>;
	afterFeature?: (vendor: Vendor, instanceUrl: string) => Promise<void>;
	knownKeys?: () => Record<string, string>;
};

const AUTH = `Bearer ${USER.ADMIN.TOKEN}`;

/**
 * Binds every scenario of a feature run against an instance of its own,
 * started with `envOverrides`: each holds an optional `Given these requests
 * are sent:` or the rows of its tables, an optional `this read is cached:`,
 * and a `Then these requests get these responses:`, the request|response
 * tables run row after row. `beforeFeature` and `afterFeature` get the
 * instance's url, so a collection they create or drop is in the schema the
 * instance holds: the main instance shares no bus with it and never hears of
 * a collection the instance created. `knownKeys` names what a `<name>` stands
 * for from a scenario's start, such as the url of a server the feature runs.
 */
export function defineSpawnedWriteFeature(
	featurePath: string,
	featureOptions: SpawnedFeatureOptions,
) {
	const feature = loadFeature(featurePath);

	describe.each(vendors)('%s', (vendor) => {
		const env = cloneDeep(config.envs);
		let instance: ChildProcess;

		beforeAll(async () => {
			const port = await freePortOfWorker();
			env[vendor].PORT = String(port);
			env[vendor]['PUBLIC_URL'] = getUrl(vendor, env);

			Object.assign(
				env[vendor],
				featureOptions.envOverrides,
				auditEnvForFeature(feature, vendor),
			);

			// Its output is not read, so it is not piped: a full pipe stalls the
			// instance's synchronous log writes, and every request with them.
			instance = spawn('node', [paths.cli, 'start'], {
				cwd: paths.cwd,
				stdio: 'ignore',
				env: env[vendor],
			});

			await awaitDirectusConnection(port);
			await featureOptions.beforeFeature?.(vendor, getUrl(vendor, env));
			await warmUpAuditedInstance(feature, vendor, getUrl(vendor, env));
		}, 60_000);

		afterAll(async () => {
			await featureOptions.afterFeature?.(vendor, getUrl(vendor, env));
			await stopSpawnedInstance(instance);
		}, 60_000);

		defineFeature(feature, (scenario) => {
			for (const { title } of feature.scenarios) {
				scenario(title, ({ given, then, and }) => {
					const scenarioKeys: ScenarioKeys = {
						run: randomUUID(),
						keysByName: {},
						knownKeys: featureOptions.knownKeys,
					};

					const receivedResponses: Response[] = [];

					given.optional('these requests are sent:', async (table: Row[]) => {
						await sendRows(getUrl(vendor, env), scenarioKeys, table, true, vendor);
					});

					bindTableRowsSteps(given, feature, title, (tableName, tableRows) => {
						return insertTableRows(vendor, tableName, tableRows.map((row) => {
							return Object.fromEntries(Object.entries(row).map(([column, cell]) => {
								return [column, withKeys(cell, scenarioKeys)];
							}));
						}));
					});

					// The first send fills the cache; the row's response is the second's.
					and.optional('this read is cached:', async (table: Row[]) => {
						await sendRows(
							getUrl(vendor, env),
							scenarioKeys,
							table.map(({ request: requestText }) => {
								return { request: requestText, response: '' };
							}),
							true,
							vendor,
						);

						await sendRows(
							getUrl(vendor, env),
							scenarioKeys,
							table,
							false,
							vendor,
						);
					});

					then('these requests get these responses:', async (table: Row[]) => {
						receivedResponses.push(...await sendRows(
							getUrl(vendor, env),
							scenarioKeys,
							table,
							false,
							vendor,
						));
					});

					defineStatementCountsStep(and, vendor, receivedResponses);
				}, 60_000);
			}
		});
	});
}

// `<run>` is unique to the scenario; a `<name>` met for the first time stands
// for a fresh uuid, or for the key a remembering row stored before.
export function withKeys(cell: string, scenarioKeys: ScenarioKeys) {
	return cell.replaceAll(/<([\w-]+)>/g, (_placeholder, name: string) => {
		if (name === 'run') {
			return scenarioKeys.run;
		}

		// A scenario is bound before `beforeFeature` runs, so a known key is read
		// when a step meets it.
		scenarioKeys.keysByName[name] ??= scenarioKeys.knownKeys?.()[name]
			?? randomUUID();

		return scenarioKeys.keysByName[name];
	});
}

// The tus header: each value base64, each pair a key and its value.
function uploadMetadataHeader(uploadMetadata: Record<string, string>) {
	return Object.entries(uploadMetadata)
		.map(([metadataKey, metadataValue]) => {
			return `${metadataKey} ${Buffer.from(metadataValue).toString('base64')}`;
		})
		.join(',');
}

function sendRequest(instanceUrl: string, requestCell: RequestCell) {
	const {
		as: token,
		method,
		path,
		query = {},
		headers = {},
		upload_metadata: uploadMetadata,
		payload,
		body,
	} = requestCell;

	const pendingRequest = {
		DELETE: () => request(instanceUrl).delete(path),
		GET: () => request(instanceUrl).get(path),
		HEAD: () => request(instanceUrl).head(path),
		PATCH: () => request(instanceUrl).patch(path),
		POST: () => request(instanceUrl).post(path),
	}[method]();

	const authorization = token === undefined
		? AUTH
		: `Bearer ${token}`;

	pendingRequest
		.query(query)
		.set(headers)
		.set('Authorization', authorization);

	if (uploadMetadata !== undefined) {
		pendingRequest.set('Upload-Metadata', uploadMetadataHeader(uploadMetadata));
	}

	if (body !== undefined) {
		return pendingRequest.send(Buffer.from(body));
	}

	return payload === undefined
		? pendingRequest
		: pendingRequest.send(payload as object);
}

// Only what the response cell states is compared: a header by its lowercase
// name, `text` against the raw body. A header the response does not send
// reads as `null`, so a cell can state its absence.
function receivedPart(response: Response, expectedResponse: ResponseCell) {
	return {
		code: response.statusCode,
		body: response.body,
		...(expectedResponse.text === undefined
			? {}
			: { text: response.text }),
		headers: Object.fromEntries(
			Object.entries({
				...Object.fromEntries(
					Object.keys(lowercaseHeaders(expectedResponse).headers ?? {})
						.map((name) => {
							return [name, null];
						}),
				),
				...response.headers,
			}).map(([name, value]) => {
				return [
					name,
					Array.isArray(lowercaseHeaders(expectedResponse).headers?.[name])
						? String(value)
							.split(', ')
							.sort()
						: value,
				];
			}),
		),
	};
}

function lowercaseHeaders(expectedResponse: ResponseCell) {
	if (expectedResponse.headers === undefined) {
		return expectedResponse;
	}

	return {
		...expectedResponse,
		headers: Object.fromEntries(
			Object.entries(expectedResponse.headers).map(([name, value]) => {
				// A list states a comma-separated header in any order.
				return [
					name.toLowerCase(),
					Array.isArray(value)
						? [...value].sort()
						: value,
				];
			}),
		),
	};
}

// One row at a time, so a row can name the key one before it remembered. A
// remembered header keeps its last path segment: the upload a `Location`
// names, or the `Directus-File-Id` whole.
async function sendRows(
	instanceUrl: string,
	scenarioKeys: ScenarioKeys,
	table: Row[],
	allowsBlankResponse: boolean,
	vendor: Vendor,
) {
	const responses: Response[] = [];

	for (const { request: requestText, response: responseText } of table) {
		const requestCell = cellOfKnownKeys<RequestCell>(
			'request',
			loadYaml(withKeys(requestText, scenarioKeys), {
				schema: yamlSchemaFor(vendor),
			}),
			REQUEST_CELL_KEYS,
			'spawned-write-steps.ts',
		);

		const expectedResponse = responseCellOf<ResponseCell>(
			allowsBlankResponse
				? loadYaml(withKeys(responseText, scenarioKeys)) ?? {}
				: loadYaml(withKeys(responseText, scenarioKeys)),
			RESPONSE_CELL_KEYS,
			'spawned-write-steps.ts',
		);

		let response!: Response;

		// An `eventually` row polls, for what lands after the response does.
		if (requestCell.eventually) {
			await expect.poll(async () => {
				response = await sendRequest(instanceUrl, requestCell);

				return receivedPart(response, expectedResponse);
			}, { timeout: 10_000, interval: 250 }).toMatchObject(
				lowercaseHeaders(expectedResponse),
			);
		}
		else {
			response = await sendRequest(instanceUrl, requestCell);

			expect(receivedPart(response, expectedResponse)).toMatchObject(
				lowercaseHeaders(expectedResponse),
			);
		}

		responses.push(response);

		if (requestCell.remember !== undefined) {
			scenarioKeys.keysByName[requestCell.remember] = rememberedText(
				requestCell.remember,
				response.body.data?.id,
			);
		}

		if (requestCell.remember_session !== undefined) {
			scenarioKeys.keysByName[requestCell.remember_session] = rememberedText(
				requestCell.remember_session,
				sessionTokenOf(response),
			);
		}

		for (const [name, headerName] of Object.entries(
			requestCell.remember_headers ?? {},
		)) {
			scenarioKeys.keysByName[name] = rememberedText(
				name,
				response.headers[headerName.toLowerCase()],
			)
				.split('/')
				.at(-1)!;
		}
	}

	return responses;
}
