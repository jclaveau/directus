import { oneLine } from '@directus/utils';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
	findAuthProvider,
	findProviderNameByKind,
	getAuthProvider,
	registerAuthProviders,
} from './auth.js';
import {
	PasswordAuthProtocol,
	OAuth2AuthProtocol,
	OpenIDAuthProtocol,
} from './auth/protocols/index.js';
import { getConfigFromEnv } from './utils/get-config-from-env.js';

// Hoisted: `constants.ts` reads the env as `auth.ts` imports it.
const mockedDeps = vi.hoisted(() => {
	return {
		logger: { error: vi.fn(), warn: vi.fn() },
		env: { AUTH_PROVIDERS: [] } as Record<string, unknown>,
	};
});

vi.mock('@directus/env', () => ({ useEnv: () => mockedDeps.env }));
vi.mock('./database/index.js', () => ({ default: vi.fn() }));
vi.mock('./utils/get-schema.js', () => ({ getSchema: vi.fn() }));
vi.mock('./utils/get-config-from-env.js', () => ({ getConfigFromEnv: vi.fn() }));
vi.mock('./logger/index.js', () => ({ useLogger: () => mockedDeps.logger }));

vi.mock('./auth/protocols/index.js', () => {
	return {
		LDAPAuthProtocol: vi.fn(),
		PasswordAuthProtocol: vi.fn(function () {
			return { protocol: 'password' };
		}),
		OAuth2AuthProtocol: vi.fn(function () {
			return { protocol: 'oauth2' };
		}),
		OpenIDAuthProtocol: vi.fn(),
		SAMLAuthProtocol: vi.fn(),
	};
});

beforeEach(() => {
	vi.spyOn(process, 'exit').mockImplementation(() => {
		throw new Error('process.exit');
	});
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.clearAllMocks();
});

test('registers the email provider as AUTH_PROVIDERS lists it', async () => {
	mockedDeps.env = { AUTH_PROVIDERS: ['email'] };
	vi.mocked(getConfigFromEnv).mockReturnValue({ protocol: 'password' });

	await registerAuthProviders();

	expect(PasswordAuthProtocol).toHaveBeenCalledExactlyOnceWith(
		{ knex: undefined, schema: undefined },
		{ provider: 'email' },
	);

	expect(getAuthProvider('email')).toEqual({ protocol: 'password' });
	expect(() => getAuthProvider('github')).toThrow(/^Invalid config\.$/);
});

test('registers the email provider when AUTH_PROVIDERS is empty', async () => {
	mockedDeps.env = { AUTH_PROVIDERS: [] };
	vi.mocked(getConfigFromEnv).mockReturnValue({ protocol: 'password' });

	await registerAuthProviders();

	expect(PasswordAuthProtocol).toHaveBeenCalledExactlyOnceWith(
		{ knex: undefined, schema: undefined },
		{ provider: 'email' },
	);
});

test('registers no email provider when AUTH_PROVIDERS leaves it out', async () => {
	mockedDeps.env = { AUTH_PROVIDERS: ['github'] };

	vi.mocked(getConfigFromEnv).mockReturnValue({
		protocol: 'oauth2',
		requireVerifiedEmail: false,
	});

	await registerAuthProviders();

	expect(PasswordAuthProtocol).not.toHaveBeenCalled();
});

test('registers each provider AUTH_PROVIDERS lists', async () => {
	mockedDeps.env = { AUTH_PROVIDERS: ['github'] };

	vi.mocked(getConfigFromEnv).mockReturnValue({
		protocol: 'oauth2',
		requireVerifiedEmail: false,
	});

	await registerAuthProviders();

	expect(getAuthProvider('github')).toEqual({ protocol: 'oauth2' });
});

test('an oauth2 provider without the key fails the boot', async () => {
	mockedDeps.env = { AUTH_PROVIDERS: ['sso'] };
	vi.mocked(getConfigFromEnv).mockReturnValue({ protocol: 'oauth2' });

	await expect(registerAuthProviders()).rejects.toThrow('process.exit');

	expect(mockedDeps.logger.error).toHaveBeenCalledExactlyOnceWith(
		'"AUTH_SSO_REQUIRE_VERIFIED_EMAIL" is true by default, but provider'
		+ ' "sso" (oauth2) can\'t tell a verified email:'
		+ ' set "AUTH_SSO_EMAIL_VERIFIED_KEY",'
		+ ' or set "AUTH_SSO_REQUIRE_VERIFIED_EMAIL" to false',
	);

	expect(OAuth2AuthProtocol).not.toHaveBeenCalled();
});

test('an openid provider boots, requiring a verified email', async () => {
	mockedDeps.env = { AUTH_PROVIDERS: ['sso'] };
	vi.mocked(getConfigFromEnv).mockReturnValue({ protocol: 'openid' });

	await registerAuthProviders();

	expect(mockedDeps.logger.error).not.toHaveBeenCalled();

	expect(OpenIDAuthProtocol).toHaveBeenCalledExactlyOnceWith(
		{ knex: undefined, schema: undefined },
		{ provider: 'sso' },
	);

	expect(getAuthProvider('sso')).toBeInstanceOf(OpenIDAuthProtocol);
});

test('findAuthProvider answers undefined for an unknown provider', async () => {
	mockedDeps.env = { AUTH_PROVIDERS: ['email'] };
	vi.mocked(getConfigFromEnv).mockReturnValue({ protocol: 'password' });

	await registerAuthProviders();

	expect(findAuthProvider('email')).toEqual({ protocol: 'password' });
	expect(findAuthProvider('gitlab')).toBe(undefined);
});

test(oneLine`
	findProviderNameByKind answers the provider of an identity kind, undefined for
	a kind no provider logs in with
`, async () => {
	mockedDeps.env = { AUTH_PROVIDERS: ['email'] };
	vi.mocked(getConfigFromEnv).mockReturnValue({ protocol: 'password' });

	vi.mocked(PasswordAuthProtocol).mockImplementationOnce(function () {
		return { protocol: 'password', identityKind: 'email' } as any;
	});

	await registerAuthProviders();

	expect(findProviderNameByKind('email')).toBe('email');
	expect(findProviderNameByKind('gitlab')).toBe(undefined);
});
