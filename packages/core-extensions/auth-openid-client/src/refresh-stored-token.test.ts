import { InvalidTokenError } from '@directus/errors';
import type { AuthProtocolContext, User } from '@directus/extensions-sdk/scalabus';
import { errors } from 'openid-client';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { refreshStoredToken } from './refresh-stored-token.js';

const fakeLogger = { warn: vi.fn() };
const updateIdentityAuthData = vi.fn();
const clientRefresh = vi.fn();
const dbOptions = { knex: 'knex-handle', schema: 'schema-handle' } as any;

const refreshOptions = {
	context: {
		auth: { updateIdentityAuthData },
		logger: fakeLogger,
	} as unknown as AuthProtocolContext,
	dbOptions,
	protocolName: 'openid' as const,
	providerName: 'oidc',
	readClient: async () => ({ refresh: clientRefresh }) as any,
};

afterEach(() => {
	vi.resetAllMocks();
});

describe('refreshStoredToken', () => {
	test.each([
		{ auth_data: '{"refreshToken":"old-token"}' },
		{ auth_data: { refreshToken: 'old-token' } },
	])('stores the rotated token of $auth_data', async ({ auth_data }) => {
		clientRefresh.mockResolvedValue({ refresh_token: 'new-token' });

		await refreshStoredToken(
			{ identity: { id: 'identity-1', auth_data } } as unknown as User,
			refreshOptions,
		);

		expect(clientRefresh).toHaveBeenCalledExactlyOnceWith('old-token');

		expect(updateIdentityAuthData).toHaveBeenCalledExactlyOnceWith(
			dbOptions,
			'identity-1',
			'{"refreshToken":"new-token"}',
		);
	});

	test('stores nothing when the provider keeps the token', async () => {
		clientRefresh.mockResolvedValue({});

		await refreshStoredToken(
			{
				identity: {
					id: 'identity-1',
					auth_data: '{"refreshToken":"old-token"}',
				},
			} as unknown as User,
			refreshOptions,
		);

		expect(clientRefresh).toHaveBeenCalledExactlyOnceWith('old-token');
		expect(updateIdentityAuthData).not.toHaveBeenCalled();
	});

	test.each([
		{ identity: null },
		{ identity: { id: 'identity-1', auth_data: null } },
		{ identity: { id: 'identity-1', auth_data: 'null' } },
		{ identity: { id: 'identity-1', auth_data: '{}' } },
	])('asks the provider nothing for $identity', async ({ identity }) => {
		await refreshStoredToken({ identity } as unknown as User, refreshOptions);

		expect(clientRefresh).not.toHaveBeenCalled();
		expect(fakeLogger.warn).not.toHaveBeenCalled();
	});

	test('logs session data it cannot parse', async () => {
		await refreshStoredToken(
			{ identity: { id: 'identity-1', auth_data: 'not-json' } } as unknown as User,
			refreshOptions,
		);

		expect(clientRefresh).not.toHaveBeenCalled();

		expect(fakeLogger.warn).toHaveBeenCalledExactlyOnceWith(
			'[openid:oidc] Session data of identity "identity-1" isn\'t valid JSON',
		);
	});

	test('answers the api error of a refused refresh', async () => {
		clientRefresh.mockRejectedValue(
			new errors.OPError({ error: 'invalid_grant' }),
		);

		await expect(refreshStoredToken(
			{
				identity: {
					id: 'identity-1',
					auth_data: '{"refreshToken":"old-token"}',
				},
			} as unknown as User,
			refreshOptions,
		)).rejects.toEqual(new InvalidTokenError());

		expect(updateIdentityAuthData).not.toHaveBeenCalled();
	});
});
