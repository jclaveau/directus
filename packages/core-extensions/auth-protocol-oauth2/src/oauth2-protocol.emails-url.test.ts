import { ServiceUnavailableError } from '@directus/errors';
import type { AuthProtocolContext } from '@directus/extensions-sdk/scalabus';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createOAuth2AuthProtocol } from './oauth2-protocol.js';

const mockedDeps = vi.hoisted(() => {
	return {
		requestResource: vi.fn(),
		resolveSsoIdentity: vi.fn(async () => ({ id: 'identity-1' })),
		logger: { warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
	};
});

vi.mock('openid-client', () => {
	return {
		Issuer: function () {
			return {
				Client: function () {
					return {
						oauthCallback: async () => ({ access_token: 'access' }),
						userinfo: async () => {
							return { id: 583231, email: 'public@example.com' };
						},
						requestResource: mockedDeps.requestResource,
					};
				},
			};
		},
		generators: { codeChallenge: () => 'challenge' },
		errors: { OPError: class extends Error {}, RPError: class extends Error {} },
	};
});

const { protocolClass: OAuth2AuthProtocol } = createOAuth2AuthProtocol({
	auth: {
		PasswordAuthProtocol: class {},
		FLOW_PURPOSES: [],
		getConfigFromEnv: () => ({}),
		toCallbackUrl: () => 'http://localhost:8055/callback',
		resolveSsoIdentity: mockedDeps.resolveSsoIdentity,
	},
	logger: mockedDeps.logger,
} as unknown as AuthProtocolContext);

async function loginWithGithub(
	emailsUrl = 'https://api.github.com/user/emails',
): Promise<void> {
	await new OAuth2AuthProtocol({} as any, {
		provider: 'github',
		authorizeUrl: 'https://github.com/login/oauth/authorize',
		accessUrl: 'https://github.com/login/oauth/access_token',
		profileUrl: 'https://api.github.com/user',
		emailsUrl,
		identifierKey: 'id',
		clientId: 'client-id',
		clientSecret: 'client-secret',
	}).getIdentity(
		{ code: 'code', codeVerifier: 'verifier', state: 'state' },
		{ purpose: 'login', accountUserId: null },
	);
}

afterEach(() => {
	vi.clearAllMocks();
});

describe('AUTH_<P>_EMAILS_URL (182 A)', () => {
	test('takes the primary address, with its verification', async () => {
		mockedDeps.requestResource.mockResolvedValueOnce({
			statusCode: 200,
			body: Buffer.from(JSON.stringify([
				{ email: 'old@example.com', primary: false, verified: true },
				{ email: 'ana@example.com', primary: true, verified: true },
				{
					email: '583231+ana@users.noreply.github.com',
					primary: false,
					verified: true,
				},
			])),
		});

		await loginWithGithub();

		expect(mockedDeps.requestResource.mock.calls).toStrictEqual([[
			'https://api.github.com/user/emails',
			'access',
			{ headers: { Accept: 'application/json' } },
		]]);

		expect(mockedDeps.resolveSsoIdentity).toHaveBeenCalledExactlyOnceWith(
			expect.anything(),
			expect.objectContaining({
				identifier: '583231',
				email: 'ana@example.com',
				emailVerifiedClaim: true,
				requireVerifiedEmail: true,
			}),
			{ purpose: 'login', accountUserId: null },
		);
	});

	test('sends the unverified primary address as unverified', async () => {
		mockedDeps.requestResource.mockResolvedValueOnce({
			statusCode: 200,
			body: Buffer.from(JSON.stringify([
				{ email: 'ana@example.com', primary: true, verified: false },
			])),
		});

		await loginWithGithub();

		expect(mockedDeps.resolveSsoIdentity).toHaveBeenCalledExactlyOnceWith(
			expect.anything(),
			expect.objectContaining({
				email: 'ana@example.com',
				emailVerifiedClaim: false,
			}),
			{ purpose: 'login', accountUserId: null },
		);
	});

	test('sends no address for a primary no-reply one', async () => {
		mockedDeps.requestResource.mockResolvedValueOnce({
			statusCode: 200,
			body: Buffer.from(JSON.stringify([{
				email: '583231+ana@users.noreply.github.com',
				primary: true,
				verified: true,
			}])),
		});

		await loginWithGithub();

		expect(mockedDeps.resolveSsoIdentity).toHaveBeenCalledExactlyOnceWith(
			expect.anything(),
			expect.objectContaining({
				email: undefined,
				emailVerifiedClaim: undefined,
			}),
			{ purpose: 'login', accountUserId: null },
		);
	});

	test('sends no address when the user declined the scope', async () => {
		mockedDeps.requestResource.mockResolvedValueOnce({
			statusCode: 404,
			body: Buffer.from('{"message":"Not Found"}'),
		});

		await loginWithGithub();

		expect(mockedDeps.resolveSsoIdentity).toHaveBeenCalledExactlyOnceWith(
			expect.anything(),
			expect.objectContaining({
				email: undefined,
				emailVerifiedClaim: undefined,
			}),
			{ purpose: 'login', accountUserId: null },
		);

		expect(mockedDeps.logger.warn.mock.calls).toStrictEqual([[
			'[oauth2:github] "https://api.github.com/user/emails" refused the'
				+ ' addresses with a 404',
		]]);
	});

	test('refuses the login while the list is down', async () => {
		mockedDeps.requestResource.mockResolvedValueOnce({
			statusCode: 502,
			body: Buffer.from(''),
		});

		await expect(loginWithGithub()).rejects.toStrictEqual(
			new ServiceUnavailableError({
				service: 'oauth2',
				reason: '"https://api.github.com/user/emails" answered 502',
			}),
		);

		expect(mockedDeps.resolveSsoIdentity).not.toHaveBeenCalled();
	});

	test.each([
		{ title: 'no JSON', body: '<html>' },
		{ title: 'an object', body: '{"emails":[]}' },
		{ title: 'null', body: 'null' },
		{ title: 'a list of strings', body: '["ana@example.com"]' },
		{ title: 'a primary without its address', body: '[{"primary":true}]' },
	])('refuses the login on $title', async ({ body }) => {
		mockedDeps.requestResource.mockResolvedValueOnce({
			statusCode: 200,
			body: Buffer.from(body),
		});

		await expect(loginWithGithub()).rejects.toStrictEqual(
			new ServiceUnavailableError({
				service: 'oauth2',
				reason: '"https://api.github.com/user/emails" answered no address list',
			}),
		);

		expect(mockedDeps.resolveSsoIdentity).not.toHaveBeenCalled();
	});

	test('an empty AUTH_<P>_EMAILS_URL leaves the email to the profile', async () => {
		await loginWithGithub('');

		expect(mockedDeps.requestResource).not.toHaveBeenCalled();

		expect(mockedDeps.resolveSsoIdentity).toHaveBeenCalledExactlyOnceWith(
			expect.anything(),
			expect.objectContaining({ email: 'public@example.com' }),
			{ purpose: 'login', accountUserId: null },
		);
	});

	test('rethrows a failed request', async () => {
		mockedDeps.requestResource.mockRejectedValueOnce(new Error('socket hang up'));

		await expect(loginWithGithub()).rejects.toStrictEqual(
			new Error('socket hang up'),
		);
	});
});
