import config, { getUrl, paths, type Env } from '@common/config';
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
import { spawn, type ChildProcess } from 'child_process';
import { randomUUID } from 'crypto';
import { freePortOfWorker } from '@utils/free-port-of-worker';
import { load as loadYaml } from 'js-yaml';
import { cloneDeep } from 'lodash-es';
import request, { type Response } from 'supertest';
import { afterAll, beforeAll, describe, expect } from 'vitest';
import {
	MockIdentityProvider,
	type IdentityProfile,
	type RegisteredClient,
} from './sso-identity-provider';
import {
	awaitFreshTotpStep,
	yamlSchemaFor,
} from '../system/singular-write-steps';

type LoginCell = {
	login?: string;
	register?: string;
	link?: string;
	reauthenticate?: string;
	session?: string;
	profile: IdentityProfile;
	userinfo?: IdentityProfile;
	token_type?: string;
	code?: string;
	registered_client?: Partial<RegisteredClient>;
	remember_session?: string;
	remember_proof?: string;
	redirect?: string;
	prompt?: boolean | string;
	start_query?: string;
	authorize_error?: string;
	logged_in_ago?: number;
	callback_method?: 'GET' | 'POST';
	headers?: Record<string, string>;
	flow_cookie?: string;
	remember_flow_cookie?: string;
	remember_access?: string;
	before_callback?: RequestCell;
	browser?: string;
};

type RequestCell = {
	method: 'GET' | 'POST' | 'PATCH';
	path: string;
	query?: Record<string, string>;
	payload?: unknown;
	as?: string;
	remember?: string;
	remember_session?: string;
	browser?: string;
};

const FLOW_PURPOSES = ['login', 'register', 'link', 'reauthenticate'] as const;

const LOGIN_CELL_KEYS = [
	'login',
	'register',
	'link',
	'reauthenticate',
	'session',
	'profile',
	'userinfo',
	'token_type',
	'code',
	'registered_client',
	'remember_session',
	'remember_proof',
	'redirect',
	'prompt',
	'start_query',
	'authorize_error',
	'logged_in_ago',
	'callback_method',
	'headers',
	'flow_cookie',
	'remember_flow_cookie',
	'remember_access',
	'before_callback',
	'browser',
] as const satisfies readonly (keyof LoginCell)[];

const REQUEST_CELL_KEYS = [
	'method',
	'path',
	'query',
	'payload',
	'as',
	'remember',
	'remember_session',
	'browser',
] as const satisfies readonly (keyof RequestCell)[];

const RESPONSE_CELL_KEYS = ['code', 'headers', 'body'] as const;

const FLOW_RESPONSE_CELL_KEYS = [
	...RESPONSE_CELL_KEYS,
	'authorize_query',
	'restart_query',
	'cookies',
] as const;

type Row = { request: string; response: string };

type SsoInstance = {
	vendorEnv: Env;
	providersByName: Record<string, MockIdentityProvider>;
	mockNameByProvider: Record<string, MockName>;
	keysByName: Record<string, string>;
	/** The address proof cookie each browser holds, by the `browser` name */
	proofCookieByBrowser: Record<string, string>;
};

type MockName = 'mockoauth' | 'mockopenid';

type FlowAnswer = {
	response: Response;
	/** The query Directus sent the browser to the provider with */
	authorizeQuery?: Record<string, string>;
	/** The query its callback sent the browser back to the provider with */
	restartQuery?: Record<string, string>;
};

const AUTH = `Bearer ${USER.ADMIN.TOKEN}`;

/** 452 A: what the browser an SSO login minted a proof in holds */
const PROOF_COOKIE_NAME = 'directus_address_proof';

/** The browser of a row naming none */
const DEFAULT_BROWSER = 'default';

export const SSO_CLIENT_ID = 'sso-blackbox-client';

export const SSO_CLIENT_SECRET = 'sso-blackbox-secret';

const REGISTRATION_FIELDS = [
	'public_registration',
	'public_registration_email_filter',
];

/**
 * Binds a feature whose scenarios each hold `Then these requests get these
 * responses:`, after any `the rows of <table>:`, against an instance of its
 * own trusting the `mockoauth` (OAuth2) and `mockopenid` (OpenID) providers
 * this file starts. A row is a request to
 * that instance, or a `login: <provider>` walking the code flow with `profile`
 * as the provider's answer, `userinfo` as its `/userinfo` answer when it differs
 * (454 A), `token_type` as the one its `/token` answers (466 A), and `code`,
 * when given, as the code it hands back;
 * `registered_client` changes the client the provider knows for that login.
 * A `register: <provider>` walks the same flow from `/users/register/<provider>`,
 * public registration open the time the feature runs. A `link: <provider>`
 * walks it from `/users/me/identities/<provider>`, a `reauthenticate:
 * <provider>` from `/auth/reauthenticate/<provider>`, `session` sent as the
 * refresh-token cookie; a start refused before the provider is the row's
 * response. `remember_session: name` keeps a flow's or a request's refresh
 * token, `remember_proof: name` the `proof` proof of its error, and a
 * request's `remember: name` the id of the item it answers; `<public_url>`
 * stands for the instance's PUBLIC_URL, `<user_login_url>` for its
 * USER_LOGIN_URL.
 * A flow's `redirect` is the start's `?redirect=`, `before_callback` a request
 * as the admin sent once the provider answered, `flow_cookie` the value the
 * callback sends as the flow cookie in place of the signed one (`''` sends
 * none); `remember_flow_cookie: name` keeps the signed one. `prompt` is the
 * start's `?prompt=`, `start_query` its whole query as it is sent,
 * `authorize_error` the `error` the provider answers in place of a code, `headers`
 * the callback's, `callback_method: POST` a provider answering by form_post,
 * and `logged_in_ago` the seconds since the person logged in to the provider.
 * A flow's response may state
 * `authorize_query`, the query Directus sent the browser to the provider with,
 * `restart_query`, the one its callback sent it back there with, and `cookies`,
 * the names of those it gives a value. A redirect carrying a proof keeps it
 * under `remember_proof` before it is compared.
 * `remember_access: name` keeps a flow's access token, a request's `as:
 * <name>` sends it in place of the admin's.
 * A row runs in its `browser`, one of its own by name, the same one when it
 * names none: a request sends the address proof cookie a row of its browser
 * got (452 A).
 * `mockNameByProvider` lets a provider the feature declares beside the two
 * be served by one of them: `{ mockclosed: 'mockoauth' }`.
 * A scenario may end with the statements its requests ran on postgres.
 */
export function defineSsoFeature(
	featurePath: string,
	authEnv: (issuerUrlByProvider: Record<string, string>) => Record<
		string,
		string
	>,
	hooks: {
		beforeFeature?: (vendor: Vendor) => Promise<void>;
		afterFeature?: (vendor: Vendor) => Promise<void>;
		mockNameByProvider?: Record<string, MockName>;
	} = {},
) {
	const feature = loadFeature(featurePath);

	describe.each(vendors)('%s', (vendor) => {
		const ssoInstance: SsoInstance = {
			vendorEnv: cloneDeep(config.envs),
			// The redirect URIs wait for the instance's port.
			providersByName: {
				mockoauth: new MockIdentityProvider({
					client_id: SSO_CLIENT_ID,
					client_secret: SSO_CLIENT_SECRET,
					redirect_uris: [],
				}, false),
				mockopenid: new MockIdentityProvider({
					client_id: SSO_CLIENT_ID,
					client_secret: SSO_CLIENT_SECRET,
					redirect_uris: [],
				}, true),
			},
			mockNameByProvider: hooks.mockNameByProvider ?? {},
			keysByName: {},
			proofCookieByBrowser: {},
		};

		let instance: ChildProcess;
		let registrationSettings: Record<string, unknown> = {};

		beforeAll(async () => {
			await hooks.beforeFeature?.(vendor);

			const readSettings = await request(getUrl(vendor))
				.get('/settings')
				.query({ fields: REGISTRATION_FIELDS.join(',') })
				.set('Authorization', AUTH);

			expect(readSettings.statusCode).toBe(200);

			registrationSettings = readSettings.body.data;

			const openedSettings = await request(getUrl(vendor))
				.patch('/settings')
				.send({ public_registration: true })
				.set('Authorization', AUTH);

			expect(openedSettings.statusCode).toBe(200);

			for (const provider of Object.values(ssoInstance.providersByName)) {
				await provider.start();
			}

			const vendorEnv = ssoInstance.vendorEnv[vendor];

			vendorEnv.PORT = String(await freePortOfWorker());
			vendorEnv['PUBLIC_URL'] = `http://127.0.0.1:${vendorEnv.PORT}`;
			ssoInstance.keysByName['public_url'] = vendorEnv['PUBLIC_URL'];
			ssoInstance.keysByName['user_login_url'] = vendorEnv['USER_LOGIN_URL'];

			for (const [mockName, provider] of Object.entries(
				ssoInstance.providersByName,
			)) {
				provider.registeredClient.redirect_uris = [
					mockName,
					...Object.keys(ssoInstance.mockNameByProvider)
						.filter((providerName) => {
							return ssoInstance.mockNameByProvider[providerName] === mockName;
						}),
				]
					.flatMap((providerName) => {
						return [
							`auth/login/${providerName}/callback`,
							`users/register/${providerName}/callback`,
							`users/me/identities/${providerName}/callback`,
							`auth/reauthenticate/${providerName}/callback`,
						];
					})
					.map((callbackPath) => `${vendorEnv['PUBLIC_URL']}/${callbackPath}`);
			}

			Object.assign(vendorEnv, authEnv({
				mockoauth: ssoInstance.providersByName['mockoauth']!.issuerUrl,
				mockopenid: ssoInstance.providersByName['mockopenid']!.issuerUrl,
			}));

			Object.assign(vendorEnv, auditEnvForFeature(feature, vendor));

			// An unread stdout pipe fills and stalls the instance mid-feature
			instance = spawn('node', [paths.cli, 'start'], {
				cwd: paths.cwd,
				env: vendorEnv,
				stdio: 'ignore',
			});

			await awaitDirectusConnection(Number(vendorEnv.PORT));

			await warmUpAuditedInstance(
				feature,
				vendor,
				getUrl(vendor, ssoInstance.vendorEnv),
			);
		}, 60_000);

		afterAll(async () => {
			await stopSpawnedInstance(instance);

			for (const provider of Object.values(ssoInstance.providersByName)) {
				await provider.stop();
			}

			const restoredSettings = await request(getUrl(vendor))
				.patch('/settings')
				.send(registrationSettings)
				.set('Authorization', AUTH);

			expect(restoredSettings.statusCode).toBe(200);

			await hooks.afterFeature?.(vendor);
		}, 60_000);

		defineFeature(feature, (scenario) => {
			for (const { title } of feature.scenarios) {
				scenario(title, ({ given, then, and }) => {
					const receivedResponses: Response[] = [];

					bindTableRowsSteps(given, feature, title, (tableName, tableRows) => {
						return insertTableRows(
							vendor,
							tableName,
							tableRows.map((tableRow) => withRowKeys(tableRow, ssoInstance)),
						);
					});

					then(
						'these requests get these responses:',
						async (table: Row[]) => {
							receivedResponses.push(
								...await sendRows(vendor, ssoInstance, table),
							);
						},
					);

					defineStatementCountsStep(and, vendor, receivedResponses);
				}, 60_000);
			}
		});
	});
}

// A `<name>` stands for what a `remember: name` row or one of its kinds stored.
function withKeys(cell: string, ssoInstance: SsoInstance) {
	return cell.replaceAll(/<([\w-]+)>/g, (_placeholder, name: string) => {
		return ssoInstance.keysByName[name] ?? `<${name}>`;
	});
}

// A `<name>` a Given's rows meet for the first time stands for a fresh uuid.
function withRowKeys(
	tableRow: Record<string, string>,
	ssoInstance: SsoInstance,
) {
	return Object.fromEntries(Object.entries(tableRow).map(([column, cell]) => {
		return [
			column,
			cell.replaceAll(/<([\w-]+)>/g, (_placeholder, name: string) => {
				return ssoInstance.keysByName[name] ??= randomUUID();
			}),
		];
	}));
}

function pathOf(location: string) {
	const { pathname, search } = new URL(location);

	return `${pathname}${search}`;
}

// The browser's part of the code flow: Directus sends it to the provider with
// a signed cookie, the provider sends it back with a code, the callback trades
// the code under that cookie.
async function logIn(
	vendor: Vendor,
	ssoInstance: SsoInstance,
	loginCell: LoginCell,
): Promise<FlowAnswer> {
	const instanceUrl = getUrl(vendor, ssoInstance.vendorEnv);

	const flowPurposes = FLOW_PURPOSES
		.filter((flowPurpose) => loginCell[flowPurpose] !== undefined);

	if (flowPurposes.length !== 1) {
		throw new Error(
			`A row names not one of ${JSON.stringify(FLOW_PURPOSES)}: ${
				JSON.stringify(loginCell)
			}`,
		);
	}

	const flowPurpose = flowPurposes[0]!;
	const providerName = loginCell[flowPurpose]!;

	const provider = ssoInstance.providersByName[
		ssoInstance.mockNameByProvider[providerName] ?? providerName
	];

	if (provider === undefined) {
		throw new Error(
			`No mock provider serves ${JSON.stringify(providerName)}: map it in`
			+ ' mockNameByProvider',
		);
	}

	const knownClient = provider.registeredClient;

	provider.nextProfile = loginCell.profile;
	provider.nextUserInfo = loginCell.userinfo ?? null;
	provider.nextTokenType = loginCell.token_type ?? 'Bearer';
	provider.nextLoginAge = loginCell.logged_in_ago ?? 0;
	provider.nextAuthorizeError = loginCell.authorize_error ?? null;
	provider.registeredClient = { ...knownClient, ...loginCell.registered_client };

	try {
		const startPaths = {
			login: `/auth/login/${providerName}`,
			register: `/users/register/${providerName}`,
			link: `/users/me/identities/${providerName}`,
			reauthenticate: `/auth/reauthenticate/${providerName}`,
		};

		const pendingStart = request(instanceUrl).get(startPaths[flowPurpose]);

		if (loginCell.redirect !== undefined) {
			pendingStart.query({ redirect: loginCell.redirect });
		}

		if (loginCell.prompt !== undefined) {
			pendingStart.query({ prompt: String(loginCell.prompt) });
		}

		if (loginCell.start_query !== undefined) {
			pendingStart.query(loginCell.start_query);
		}

		if (loginCell.session !== undefined) {
			const refreshCookieName = ssoInstance.vendorEnv[vendor][
				'REFRESH_TOKEN_COOKIE_NAME'
			] ?? 'directus_refresh_token';

			pendingStart.set('Cookie', `${refreshCookieName}=${loginCell.session}`);
		}

		const loginStart = await pendingStart;

		// Refused before the provider, as a link without a session, or sent back
		// to the start's redirect, as a link on a stale proof (197 A)
		if (
			loginStart.statusCode !== 302
			|| !loginStart.headers['location']?.startsWith(provider.issuerUrl)
		) {
			return { response: loginStart };
		}

		// `<protocol>.<provider>.<purpose>`, the protocol `oauth2` or `openid`
		const cookieSuffix = `.${providerName}.${flowPurpose}=`;

		const flowCookie = ([] as string[])
			.concat(loginStart.headers['set-cookie'] ?? [])
			.find((cookie) => cookie.includes(cookieSuffix))
			?.split(';')[0];

		if (loginCell.remember_flow_cookie !== undefined) {
			ssoInstance.keysByName[loginCell.remember_flow_cookie] = rememberedText(
				loginCell.remember_flow_cookie,
				flowCookie?.split('=')[1],
			);
		}

		const authorizeUrl = new URL(loginStart.headers['location']!);

		const authorizeAnswer = await request(provider.issuerUrl)
			.get(pathOf(authorizeUrl.href));

		expect(authorizeAnswer.statusCode).toBe(302);

		const callbackUrl = new URL(authorizeAnswer.headers['location']!);

		// A code the provider never issued, as one already traded would be.
		if (loginCell.code !== undefined) {
			callbackUrl.searchParams.set('code', loginCell.code);
		}

		if (loginCell.before_callback !== undefined) {
			await sendBeforeCallback(vendor, ssoInstance, loginCell.before_callback);
		}

		const browsedCallback = loginCell.callback_method === 'POST'
			? await postCallback(instanceUrl, callbackUrl)
			: callbackUrl;

		const callbackResponse = await request(instanceUrl)
			.get(pathOf(browsedCallback.href))
			.set({
				...loginCell.headers,
				Cookie: callbackCookieOf(flowCookie, loginCell.flow_cookie),
			});

		const callbackLocation = callbackResponse.headers['location'];

		return {
			response: callbackResponse,
			authorizeQuery: Object.fromEntries(authorizeUrl.searchParams),
			...callbackLocation?.startsWith(provider.issuerUrl) && {
				restartQuery: Object.fromEntries(new URL(callbackLocation).searchParams),
			},
		};
	}
	finally {
		provider.registeredClient = knownClient;
	}
}

// A form_post: the provider's page posts the code from its own site, the flow
// cookie (SameSite=lax) left out, then the browser follows the 303 with it
async function postCallback(instanceUrl: string, callbackUrl: URL) {
	const postedCallback = await request(instanceUrl)
		.post(callbackUrl.pathname)
		.type('form')
		.send(Object.fromEntries(callbackUrl.searchParams));

	expect(postedCallback.statusCode).toBe(303);

	return new URL(postedCallback.headers['location']!, callbackUrl);
}

// The signed flow cookie, or the one a row forges in its place
function callbackCookieOf(
	flowCookie: string | undefined,
	forgedValue: string | undefined,
) {
	if (forgedValue === undefined) {
		return flowCookie ?? '';
	}

	if (forgedValue === '') {
		return '';
	}

	if (flowCookie === undefined) {
		throw new Error(
			`The start set no flow cookie to forge as ${JSON.stringify(forgedValue)}`,
		);
	}

	return `${flowCookie.split('=')[0]}=${forgedValue}`;
}

async function sendBeforeCallback(
	vendor: Vendor,
	ssoInstance: SsoInstance,
	requestCell: RequestCell,
) {
	cellOfKnownKeys('request', requestCell, REQUEST_CELL_KEYS, 'sso-steps.ts');

	const beforeCallback = await sendRequest(vendor, ssoInstance, requestCell);

	if (beforeCallback.statusCode >= 300) {
		throw new Error(
			`The before_callback ${JSON.stringify(requestCell)} got`
			+ ` ${JSON.stringify(beforeCallback.statusCode)}:`
			+ ` ${JSON.stringify(beforeCallback.body)}`,
		);
	}

	if (requestCell.remember_session) {
		ssoInstance.keysByName[requestCell.remember_session] = rememberedText(
			requestCell.remember_session,
			beforeCallback.body.data.refresh_token,
		);
	}
}

function sendRequest(
	vendor: Vendor,
	ssoInstance: SsoInstance,
	requestCell: RequestCell,
) {
	const { method, path, query = {}, payload, as: accessToken } = requestCell;
	const instanceUrl = getUrl(vendor, ssoInstance.vendorEnv);

	const sendByMethod = {
		GET: () => request(instanceUrl).get(path),
		POST: () => request(instanceUrl).post(path),
		PATCH: () => request(instanceUrl).patch(path),
	}[method];

	if (sendByMethod === undefined) {
		throw new Error(`sso-steps.ts sends no method ${JSON.stringify(method)}`);
	}

	const pendingRequest = sendByMethod();

	pendingRequest
		.query(query)
		.set('Authorization', accessToken === undefined
			? AUTH
			: `Bearer ${accessToken}`);

	const proofCookie = ssoInstance.proofCookieByBrowser[
		requestCell.browser ?? DEFAULT_BROWSER
	];

	if (proofCookie !== undefined) {
		pendingRequest.set('Cookie', proofCookie);
	}

	return payload === undefined
		? pendingRequest
		: pendingRequest.send(payload as object);
}

async function sendRows(
	vendor: Vendor,
	ssoInstance: SsoInstance,
	table: Row[],
) {
	const schema = yamlSchemaFor(vendor);
	const receivedResponses: Response[] = [];

	for (const { request: requestText, response: responseText } of table) {
		if (requestText.includes('!totp')) {
			await awaitFreshTotpStep();
		}

		const requestCell = loadYaml(
			withKeys(requestText, ssoInstance),
			{ schema },
		) as LoginCell | RequestCell;

		const isFlowCell = FLOW_PURPOSES
			.some((flowPurpose) => flowPurpose in requestCell);

		cellOfKnownKeys(
			'request',
			requestCell,
			isFlowCell
				? LOGIN_CELL_KEYS
				: REQUEST_CELL_KEYS,
			'sso-steps.ts',
		);

		const flowAnswer: FlowAnswer = isFlowCell
			? await logIn(vendor, ssoInstance, requestCell as LoginCell)
			: {
				response: await sendRequest(
					vendor,
					ssoInstance,
					requestCell as RequestCell,
				),
			};

		const { response } = flowAnswer;

		const proofCookie = ([] as string[])
			.concat(response.headers['set-cookie'] ?? [])
			.find((cookie) => cookie.startsWith(`${PROOF_COOKIE_NAME}=`))
			?.split(';')[0];

		if (proofCookie !== undefined) {
			ssoInstance.proofCookieByBrowser[
				requestCell.browser ?? DEFAULT_BROWSER
			] = proofCookie;
		}

		const rememberedProofName = isFlowCell
			? (requestCell as LoginCell).remember_proof
			: undefined;

		if (rememberedProofName) {
			ssoInstance.keysByName[rememberedProofName] = rememberedText(
				rememberedProofName,
				response.headers['location']?.split('#proof=')[1]
					?? response.body.errors?.[0].extensions.proof,
			);
		}

		expect({
			code: response.statusCode,
			headers: response.headers,
			body: response.body,
			...isFlowCell && {
				authorize_query: flowAnswer.authorizeQuery,
				restart_query: flowAnswer.restartQuery,
				cookies: givenCookieNames(response),
			},
		})
			.toMatchObject(responseCellOf<object>(
				loadYaml(withKeys(responseText, ssoInstance), { schema }),
				isFlowCell
					? FLOW_RESPONSE_CELL_KEYS
					: RESPONSE_CELL_KEYS,
				'sso-steps.ts',
			));

		const rememberedName = requestCell.remember_session;

		if (rememberedName) {
			ssoInstance.keysByName[rememberedName] = rememberedText(
				rememberedName,
				response.body.data.refresh_token,
			);
		}

		const rememberedIdName = isFlowCell
			? undefined
			: (requestCell as RequestCell).remember;

		if (rememberedIdName) {
			ssoInstance.keysByName[rememberedIdName] = rememberedText(
				rememberedIdName,
				response.body.data.id,
			);
		}

		const rememberedAccessName = isFlowCell
			? (requestCell as LoginCell).remember_access
			: undefined;

		if (rememberedAccessName) {
			ssoInstance.keysByName[rememberedAccessName] = rememberedText(
				rememberedAccessName,
				response.body.data.access_token,
			);
		}

		// A login's statements are those of its callback, the last request
		// of the flow.
		receivedResponses.push(response);
	}

	return receivedResponses;
}

// The cookies a response gives a value, the ones it clears left out
function givenCookieNames(response: Response) {
	return ([] as string[])
		.concat(response.headers['set-cookie'] ?? [])
		.map((cookie) => cookie.split(';')[0]!.split('='))
		.filter(([, cookieValue]) => cookieValue !== '')
		.map(([cookieName]) => cookieName);
}
