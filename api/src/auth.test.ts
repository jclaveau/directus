import { oneLine } from '@directus/utils';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
	findAuthProvider,
	findProviderNameByKind,
	getAuthProvider,
	registerAuthProviders,
} from './auth.js';
import {
	PasswordAuthDriver,
	OAuth2AuthDriver,
	OpenIDAuthDriver,
} from './auth/drivers/index.js';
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

vi.mock('./auth/drivers/index.js', () => {
	return {
		LDAPAuthDriver: vi.fn(),
		PasswordAuthDriver: vi.fn(function () {
			return { driver: 'password' };
		}),
		OAuth2AuthDriver: vi.fn(function () {
			return { driver: 'oauth2' };
		}),
		OpenIDAuthDriver: vi.fn(),
		SAMLAuthDriver: vi.fn(),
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
	vi.mocked(getConfigFromEnv).mockReturnValue({ driver: 'password' });

	await registerAuthProviders();

	expect(PasswordAuthDriver).toHaveBeenCalledExactlyOnceWith(
		{ knex: undefined, schema: undefined },
		{ provider: 'email' },
	);

	expect(getAuthProvider('email')).toEqual({ driver: 'password' });
	expect(() => getAuthProvider('github')).toThrow(/^Invalid config\.$/);
});

test('registers the email provider when AUTH_PROVIDERS is empty', async () => {
	mockedDeps.env = { AUTH_PROVIDERS: [] };
	vi.mocked(getConfigFromEnv).mockReturnValue({ driver: 'password' });

	await registerAuthProviders();

	expect(PasswordAuthDriver).toHaveBeenCalledExactlyOnceWith(
		{ knex: undefined, schema: undefined },
		{ provider: 'email' },
	);
});

test('registers no email provider when AUTH_PROVIDERS leaves it out', async () => {
	mockedDeps.env = { AUTH_PROVIDERS: ['github'] };

	vi.mocked(getConfigFromEnv).mockReturnValue({
		driver: 'oauth2',
		requireVerifiedEmail: false,
	});

	await registerAuthProviders();

	expect(PasswordAuthDriver).not.toHaveBeenCalled();
});

test(oneLine`
	an email provider of another driver than password fails the boot
`, async () => {
	mockedDeps.env = { AUTH_PROVIDERS: ['email'] };
	vi.mocked(getConfigFromEnv).mockReturnValue({ driver: 'openid' });

	await expect(registerAuthProviders()).rejects.toThrow('process.exit');

	expect(mockedDeps.logger.error).toHaveBeenCalledExactlyOnceWith(
		'"AUTH_EMAIL_DRIVER" is "openid", which is not "password": the "email"'
		+ ' provider logs in with a password.',
	);

	expect(OpenIDAuthDriver).not.toHaveBeenCalled();
});

test('AUTH_PROVIDERS listing default fails the boot', async () => {
	mockedDeps.env = { AUTH_PROVIDERS: ['email', 'default'] };
	vi.mocked(getConfigFromEnv).mockReturnValue({ driver: 'password' });

	await expect(registerAuthProviders()).rejects.toThrow('process.exit');

	expect(mockedDeps.logger.error).toHaveBeenCalledExactlyOnceWith(
		'"AUTH_PROVIDERS" lists "default", which this build does not read: the'
		+ ' password login is "email".',
	);

	expect(getConfigFromEnv).toHaveBeenCalledExactlyOnceWith('AUTH_EMAIL_');
});

test('the local driver fails the boot, renamed password', async () => {
	mockedDeps.env = { AUTH_PROVIDERS: ['own'] };
	vi.mocked(getConfigFromEnv).mockReturnValue({ driver: 'local' });

	await expect(registerAuthProviders()).rejects.toThrow('process.exit');

	expect(mockedDeps.logger.error).toHaveBeenCalledExactlyOnceWith(
		'"AUTH_OWN_DRIVER" is "local": the driver is now "password", rename it.',
	);

	expect(PasswordAuthDriver).not.toHaveBeenCalled();
});

test('the email provider on the local driver fails the boot, renamed', async () => {
	mockedDeps.env = { AUTH_PROVIDERS: ['email'] };
	vi.mocked(getConfigFromEnv).mockReturnValue({ driver: 'local' });

	await expect(registerAuthProviders()).rejects.toThrow('process.exit');

	expect(mockedDeps.logger.error).toHaveBeenCalledExactlyOnceWith(
		'"AUTH_EMAIL_DRIVER" is "local": the driver is now "password", rename it.',
	);
});

test('registers each provider AUTH_PROVIDERS lists', async () => {
	mockedDeps.env = { AUTH_PROVIDERS: ['github'] };

	vi.mocked(getConfigFromEnv).mockReturnValue({
		driver: 'oauth2',
		requireVerifiedEmail: false,
	});

	await registerAuthProviders();

	expect(getAuthProvider('github')).toEqual({ driver: 'oauth2' });
});

test('an oauth2 provider without the key fails the boot', async () => {
	mockedDeps.env = { AUTH_PROVIDERS: ['sso'] };
	vi.mocked(getConfigFromEnv).mockReturnValue({ driver: 'oauth2' });

	await expect(registerAuthProviders()).rejects.toThrow('process.exit');

	expect(mockedDeps.logger.error).toHaveBeenCalledExactlyOnceWith(
		'"AUTH_SSO_REQUIRE_VERIFIED_EMAIL" is true by default, but provider'
		+ ' "sso" (oauth2) can\'t tell a verified email:'
		+ ' set "AUTH_SSO_EMAIL_VERIFIED_KEY",'
		+ ' or set "AUTH_SSO_REQUIRE_VERIFIED_EMAIL" to false',
	);

	expect(OAuth2AuthDriver).not.toHaveBeenCalled();
});

test('an openid provider boots, requiring a verified email', async () => {
	mockedDeps.env = { AUTH_PROVIDERS: ['sso'] };
	vi.mocked(getConfigFromEnv).mockReturnValue({ driver: 'openid' });

	await registerAuthProviders();

	expect(mockedDeps.logger.error).not.toHaveBeenCalled();

	expect(OpenIDAuthDriver).toHaveBeenCalledExactlyOnceWith(
		{ knex: undefined, schema: undefined },
		{ provider: 'sso' },
	);

	expect(getAuthProvider('sso')).toBeInstanceOf(OpenIDAuthDriver);
});

test('findAuthProvider answers undefined for an unknown provider', async () => {
	mockedDeps.env = { AUTH_PROVIDERS: ['email'] };
	vi.mocked(getConfigFromEnv).mockReturnValue({ driver: 'password' });

	await registerAuthProviders();

	expect(findAuthProvider('email')).toEqual({ driver: 'password' });
	expect(findAuthProvider('gitlab')).toBe(undefined);
});

test(oneLine`
	findProviderNameByKind answers the provider of an identity kind, undefined for
	a kind no provider logs in with
`, async () => {
	mockedDeps.env = { AUTH_PROVIDERS: ['email'] };
	vi.mocked(getConfigFromEnv).mockReturnValue({ driver: 'password' });

	vi.mocked(PasswordAuthDriver).mockImplementationOnce(function () {
		return { driver: 'password', identityKind: 'email' } as any;
	});

	await registerAuthProviders();

	expect(findProviderNameByKind('email')).toBe('email');
	expect(findProviderNameByKind('gitlab')).toBe(undefined);
});
