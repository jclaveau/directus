import type { AuthProtocolContext } from '@directus/extensions-sdk/scalabus';
import { EventEmitter } from 'node:events';
import { vi } from 'vitest';

export const mockedDeps = {
	ldapClient: {
		on: vi.fn(),
		search: vi.fn(),
		bind: vi.fn(),
		destroy: vi.fn(),
	},
	logger: { warn: vi.fn(), error: vi.fn() },
	readSettings: vi.fn(),
	login: vi.fn(),
	bindLimiter: { points: 0, consume: vi.fn(), delete: vi.fn() },
};

class FakeAuthProtocol {
	knex: unknown;
	schema: unknown;
	identityKind: string;

	constructor(
		protocolOptions: { knex: unknown; schema: unknown },
		providerConfig: Record<string, any>,
	) {
		this.knex = protocolOptions.knex;
		this.schema = protocolOptions.schema;
		this.identityKind = providerConfig['provider'];
	}
}

export class FakeRateLimiterRes {
	msBeforeNext: number;

	constructor(msBeforeNext: number) {
		this.msBeforeNext = msBeforeNext;
	}
}

export const fakeContext = {
	services: {
		SettingsService: vi.fn(function () {
			return { readSingleton: mockedDeps.readSettings };
		}),
		AuthenticationService: vi.fn(function () {
			return { login: mockedDeps.login };
		}),
	},
	env: {
		LOGIN_STALL_TIME: 500,
		REFRESH_TOKEN_COOKIE_NAME: 'directus_refresh_token',
		SESSION_COOKIE_NAME: 'directus_session_token',
	},
	logger: mockedDeps.logger,
	auth: {
		AuthProtocol: FakeAuthProtocol,
		createRateLimiter: vi.fn(() => mockedDeps.bindLimiter),
		RateLimiterRes: FakeRateLimiterRes,
		stall: vi.fn(),
		resolveSsoIdentity: vi.fn(),
		readPublicRegistrationOrRefuse: vi.fn(),
		getAuthProvider: vi.fn(),
		readLinkSessionUser: vi.fn(),
		asyncHandler: vi.fn((routeHandler: unknown) => routeHandler),
		checkAuthRateLimit: vi.fn(),
		respond: vi.fn(),
		getIPFromReq: vi.fn(),
		createDefaultAccountability: vi.fn(),
		REFRESH_COOKIE_OPTIONS: { httpOnly: true, path: '/' },
		SESSION_COOKIE_OPTIONS: { httpOnly: true, sameSite: 'lax' },
	},
} as unknown as AuthProtocolContext;

type SearchEvent = [string, unknown?];

/** Answer the next `client.search` with these response events, in order. */
export function replySearch(...searchEvents: SearchEvent[]) {
	mockedDeps.ldapClient.search.mockImplementationOnce(
		(_baseDn: string, _searchOptions: unknown, searchCallback: any) => {
			const searchResponse = new EventEmitter();
			searchCallback(null, searchResponse);

			for (const [eventName, eventPayload] of searchEvents) {
				searchResponse.emit(eventName, eventPayload);
			}
		},
	);
}
