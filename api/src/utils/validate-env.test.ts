import { type Env, useEnv } from '@directus/env';
import type { Logger } from 'pino';
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
	vi,
} from 'vitest';
import { registerAuthProtocol } from '../auth/protocol-registry.js';
import { registerAuthProviderPreset } from '../auth/provider-presets.js';
import { useLogger } from '../logger/index.js';
import {
	validateAuthProtocolsEnv,
	validateAttemptsWindowEnv,
	validateAuthProvidersEnv,
	validateAutoMigrateEnv,
	validateBytesEnv,
	validateChoiceEnv,
	validateCorsOriginEnv,
	validateCountEnv,
	validateDatabaseClientEnv,
	validateDurationEnv,
	validateEnv,
	validateHeaderNameEnv,
	validateMarketplaceEnabledEnv,
	validateOutOfScopeFeaturesEnv,
	validateUnreadEnv,
	validateSupportAddressEnv,
	validateUserPageUrlsEnv,
} from './validate-env.js';

// The cast of a preset's strings is the env's own (rule 62 A)
vi.mock('@directus/env', async (importOriginal) => {
	return {
		...(await importOriginal<typeof import('@directus/env')>()),
		useEnv: vi.fn(),
	};
});

vi.mock('../logger');

let mockLogger: Logger<never>;

beforeAll(() => {
	// process.exit returns never: the stub returns so the test goes on.
	vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);

	vi.mocked(useEnv, { partial: true }).mockReturnValue({
		PUBLIC_URL: 'true',
	});
});

beforeEach(() => {
	mockLogger = {
		error: vi.fn(),
	} as unknown as Logger<never>;

	vi.mocked(useLogger).mockReturnValue(mockLogger);
});

afterEach(() => {
	vi.clearAllMocks();
});

test('should not have any error when key is present', () => {
	validateEnv(['PUBLIC_URL']);

	expect(mockLogger.error).not.toHaveBeenCalled();
	expect(process.exit).not.toHaveBeenCalled();
});

test('should have error when key is missing', () => {
	validateEnv(['ABSENT_TEST_VARIABLE']);

	expect(mockLogger.error).toHaveBeenCalled();
	expect(process.exit).toHaveBeenCalled();
});

// Taking one would open no fill pause, and a new build would fill beside the
// build before.
test.each([
	{
		value: '-5m',
		message: '"CACHE_SCOPED_DEPLOY_FILL_PAUSE_MAX" Environment Variable is "-5m", '
			+ 'which is not a duration of 0 or more.',
	},
	{
		value: 'five minutes',
		message: '"CACHE_SCOPED_DEPLOY_FILL_PAUSE_MAX" Environment Variable is '
			+ '"five minutes", which is not a duration of 0 or more.',
	},
	{
		value: `1${'0'.repeat(400)}`,
		message: '"CACHE_SCOPED_DEPLOY_FILL_PAUSE_MAX" Environment Variable is '
			+ `"1${'0'.repeat(400)}", which is not a duration of 0 or more.`,
	},
])('refuses the duration $value', ({ value, message }) => {
	vi.mocked(useEnv, { partial: true })
		.mockReturnValueOnce({ CACHE_SCOPED_DEPLOY_FILL_PAUSE_MAX: value });

	validateDurationEnv(['CACHE_SCOPED_DEPLOY_FILL_PAUSE_MAX']);

	expect(mockLogger.error).toHaveBeenCalledExactlyOnceWith(message);
	expect(process.exit).toHaveBeenCalledExactlyOnceWith(1);
});

test.each([
	{
		value: '0',
		message: '"ACCOUNT_ATTEMPTS_WINDOW" Environment Variable is "0", which is '
			+ 'not a duration from 1s to 24d.',
	},
	{
		value: '999ms',
		message: '"ACCOUNT_ATTEMPTS_WINDOW" Environment Variable is "999ms", which '
			+ 'is not a duration from 1s to 24d.',
	},
	{
		value: '25d',
		message: '"ACCOUNT_ATTEMPTS_WINDOW" Environment Variable is "25d", which is '
			+ 'not a duration from 1s to 24d.',
	},
	{
		value: 'an hour',
		message: '"ACCOUNT_ATTEMPTS_WINDOW" Environment Variable is "an hour", which '
			+ 'is not a duration from 1s to 24d.',
	},
])('refuses the attempts window $value', ({ value, message }) => {
	vi.mocked(useEnv, { partial: true })
		.mockReturnValueOnce({ ACCOUNT_ATTEMPTS_WINDOW: value });

	validateAttemptsWindowEnv();

	expect(mockLogger.error).toHaveBeenCalledExactlyOnceWith(message);
	expect(process.exit).toHaveBeenCalledExactlyOnceWith(1);
});

test.each(['1s', '1h', '24d'])('takes the attempts window %j', (value) => {
	vi.mocked(useEnv, { partial: true })
		.mockReturnValueOnce({ ACCOUNT_ATTEMPTS_WINDOW: value });

	validateAttemptsWindowEnv();

	expect(mockLogger.error).not.toHaveBeenCalled();
	expect(process.exit).not.toHaveBeenCalled();
});

test.each(['0', '5m', '4.1m'])('takes the duration %j', (value) => {
	vi.mocked(useEnv, { partial: true })
		.mockReturnValueOnce({ CACHE_SCOPED_DEPLOY_FILL_PAUSE_MAX: value });

	validateDurationEnv(['CACHE_SCOPED_DEPLOY_FILL_PAUSE_MAX']);

	expect(mockLogger.error).not.toHaveBeenCalled();
	expect(process.exit).not.toHaveBeenCalled();
});

test.each([
	{
		value: '-1kb',
		message: '"QUERY_AUDIT_HEADER_MAX_SIZE" Environment Variable is "-1kb", '
			+ 'which is not a size of 0 or more.',
	},
	{
		value: 'eight kilobytes',
		message: '"QUERY_AUDIT_HEADER_MAX_SIZE" Environment Variable is '
			+ '"eight kilobytes", which is not a size of 0 or more.',
	},
	{
		value: '16k',
		message: '"QUERY_AUDIT_HEADER_MAX_SIZE" Environment Variable is "16k", '
			+ 'which is not a size of 0 or more.',
	},
	{
		value: '8KiB',
		message: '"QUERY_AUDIT_HEADER_MAX_SIZE" Environment Variable is "8KiB", '
			+ 'which is not a size of 0 or more.',
	},
	{
		value: '8,192',
		message: '"QUERY_AUDIT_HEADER_MAX_SIZE" Environment Variable is "8,192", '
			+ 'which is not a size of 0 or more.',
	},
	{
		value: '12abc',
		message: '"QUERY_AUDIT_HEADER_MAX_SIZE" Environment Variable is "12abc", '
			+ 'which is not a size of 0 or more.',
	},
	{
		value: '1e3',
		message: '"QUERY_AUDIT_HEADER_MAX_SIZE" Environment Variable is "1e3", '
			+ 'which is not a size of 0 or more.',
	},
])('refuses the size $value', ({ value, message }) => {
	vi.mocked(useEnv, { partial: true })
		.mockReturnValueOnce({ QUERY_AUDIT_HEADER_MAX_SIZE: value });

	validateBytesEnv(['QUERY_AUDIT_HEADER_MAX_SIZE']);

	expect(mockLogger.error).toHaveBeenCalledExactlyOnceWith(message);
	expect(process.exit).toHaveBeenCalledExactlyOnceWith(1);
});

test.each(['0', '8kb', '512', '1.5mb', '8 KB'])('takes the size %j', (value) => {
	vi.mocked(useEnv, { partial: true })
		.mockReturnValueOnce({ QUERY_AUDIT_HEADER_MAX_SIZE: value });

	validateBytesEnv(['QUERY_AUDIT_HEADER_MAX_SIZE']);

	expect(mockLogger.error).not.toHaveBeenCalled();
	expect(process.exit).not.toHaveBeenCalled();
});

test('refuses a size below the minimum other than 0', () => {
	vi.mocked(useEnv, { partial: true })
		.mockReturnValueOnce({ QUERY_AUDIT_HEADER_MAX_SIZE: '255' });

	validateBytesEnv(['QUERY_AUDIT_HEADER_MAX_SIZE'], 256);

	expect(mockLogger.error).toHaveBeenCalledExactlyOnceWith(
		'"QUERY_AUDIT_HEADER_MAX_SIZE" Environment Variable is "255", '
			+ 'which is neither 0 nor a size of 256 bytes or more.',
	);

	expect(process.exit).toHaveBeenCalledExactlyOnceWith(1);
});

test.each(['0', '256', '1kb'])('takes the size %j past the minimum', (value) => {
	vi.mocked(useEnv, { partial: true })
		.mockReturnValueOnce({ QUERY_AUDIT_HEADER_MAX_SIZE: value });

	validateBytesEnv(['QUERY_AUDIT_HEADER_MAX_SIZE'], 256);

	expect(mockLogger.error).not.toHaveBeenCalled();
	expect(process.exit).not.toHaveBeenCalled();
});

test.each([
	{
		value: -1,
		message: '"CACHE_SCOPED_MAX_ON_DELETE_ROWS" Environment Variable is "-1", '
			+ 'which is not a whole number of 0 or more.',
	},
	{
		value: 2.5,
		message: '"CACHE_SCOPED_MAX_ON_DELETE_ROWS" Environment Variable is "2.5", '
			+ 'which is not a whole number of 0 or more.',
	},
	{
		value: Number.NaN,
		message: '"CACHE_SCOPED_MAX_ON_DELETE_ROWS" Environment Variable is "NaN", '
			+ 'which is not a whole number of 0 or more.',
	},
	{
		value: 'ten',
		message: '"CACHE_SCOPED_MAX_ON_DELETE_ROWS" Environment Variable is "ten", '
			+ 'which is not a whole number of 0 or more.',
	},
])('refuses the count $value', ({ value, message }) => {
	vi.mocked(useEnv, { partial: true })
		// @ts-expect-error a raw env can hold "ten", the declared number refuses it
		.mockReturnValueOnce({ CACHE_SCOPED_MAX_ON_DELETE_ROWS: value });

	validateCountEnv(['CACHE_SCOPED_MAX_ON_DELETE_ROWS']);

	expect(mockLogger.error).toHaveBeenCalledExactlyOnceWith(message);
	expect(process.exit).toHaveBeenCalledExactlyOnceWith(1);
});

test.each([0, 1000])('takes the count %j', (value) => {
	vi.mocked(useEnv, { partial: true })
		.mockReturnValueOnce({ CACHE_SCOPED_MAX_ON_DELETE_ROWS: value });

	validateCountEnv(['CACHE_SCOPED_MAX_ON_DELETE_ROWS']);

	expect(mockLogger.error).not.toHaveBeenCalled();
	expect(process.exit).not.toHaveBeenCalled();
});

test('refuses a choice outside the list', () => {
	vi.mocked(useEnv, { partial: true })
		.mockReturnValueOnce({ QUERY_AUDIT_LEVEL: 'every' });

	validateChoiceEnv('QUERY_AUDIT_LEVEL', ['counts', 'full']);

	expect(mockLogger.error).toHaveBeenCalledExactlyOnceWith(
		'"QUERY_AUDIT_LEVEL" Environment Variable is "every", '
			+ 'which is not one of counts, full.',
	);

	expect(process.exit).toHaveBeenCalledExactlyOnceWith(1);
});

test('takes a choice from the list', () => {
	vi.mocked(useEnv, { partial: true })
		.mockReturnValueOnce({ QUERY_AUDIT_LEVEL: 'full' });

	validateChoiceEnv('QUERY_AUDIT_LEVEL', ['counts', 'full']);

	expect(mockLogger.error).not.toHaveBeenCalled();
	expect(process.exit).not.toHaveBeenCalled();
});

// Node throws on every `setHeader` of such a name: every response would fail.
test('refuses a header name Node cannot write', () => {
	vi.mocked(useEnv, { partial: true })
		.mockReturnValueOnce({ QUERY_AUDIT_HEADER: 'x query audit' });

	validateHeaderNameEnv('QUERY_AUDIT_HEADER');

	expect(mockLogger.error).toHaveBeenCalledExactlyOnceWith(
		'"QUERY_AUDIT_HEADER" Environment Variable is "x query audit", '
			+ 'which is not a valid header name.',
	);

	expect(process.exit).toHaveBeenCalledExactlyOnceWith(1);
});

// A boolean would turn the audit on under a header of that name.
test.each(['false', 'true', 'FALSE', '0', '1'])(
	'refuses a header name that reads as the boolean %j',
	(value) => {
		vi.mocked(useEnv, { partial: true })
			.mockReturnValueOnce({ QUERY_AUDIT_HEADER: value });

		validateHeaderNameEnv('QUERY_AUDIT_HEADER');

		expect(mockLogger.error).toHaveBeenCalledExactlyOnceWith(
			`"QUERY_AUDIT_HEADER" Environment Variable is "${value}", `
				+ 'which reads as a boolean, not a header name: leave it unset '
				+ 'to send none.',
		);

		expect(process.exit).toHaveBeenCalledExactlyOnceWith(1);
	},
);

test('takes a header name Node can write', () => {
	vi.mocked(useEnv, { partial: true })
		.mockReturnValueOnce({ QUERY_AUDIT_HEADER: 'X-Query-Audit' });

	validateHeaderNameEnv('QUERY_AUDIT_HEADER');

	expect(mockLogger.error).not.toHaveBeenCalled();
	expect(process.exit).not.toHaveBeenCalled();
});

test('refuses EXTENSIONS_PATH, which this build does not read', () => {
	vi.mocked(useEnv, { partial: true })
		.mockReturnValueOnce({ EXTENSIONS_PATH: './extensions' });

	validateUnreadEnv();

	expect(mockLogger.error).toHaveBeenCalledWith(
		'"EXTENSIONS_PATH" Environment Variable is "./extensions", which this'
			+ ' build does not read: extensions load only as the dependencies of'
			+ ' the package.json in PACKAGE_FILE_LOCATION. Unset it.',
	);

	expect(process.exit).toHaveBeenCalledWith(1);
});

test('refuses AUTH_DISABLE_DEFAULT, which this build does not read', () => {
	vi.mocked(useEnv, { partial: true })
		.mockReturnValueOnce({ AUTH_DISABLE_DEFAULT: true } as never);

	validateUnreadEnv();

	expect(mockLogger.error).toHaveBeenCalledWith(
		'"AUTH_DISABLE_DEFAULT" Environment Variable is true, which this build'
			+ ' does not read: leave "email" out of AUTH_PROVIDERS. Unset it.',
	);

	expect(process.exit).toHaveBeenCalledWith(1);
});

test('refuses AUTH_DEFAULT_ALLOW_PUBLIC_REGISTRATION, renamed', () => {
	vi.mocked(useEnv, { partial: true }).mockReturnValueOnce(
		{ AUTH_DEFAULT_ALLOW_PUBLIC_REGISTRATION: false } as never,
	);

	validateUnreadEnv();

	expect(mockLogger.error).toHaveBeenCalledWith(
		'"AUTH_DEFAULT_ALLOW_PUBLIC_REGISTRATION" Environment Variable is false,'
			+ ' which this build does not read: rename it'
			+ ' AUTH_EMAIL_ALLOW_PUBLIC_REGISTRATION.',
	);

	expect(process.exit).toHaveBeenCalledWith(1);
});

test('passes an environment without EXTENSIONS_PATH', () => {
	vi.mocked(useEnv, { partial: true })
		.mockReturnValueOnce({ PACKAGE_FILE_LOCATION: '.' });

	validateUnreadEnv();

	expect(mockLogger.error).not.toHaveBeenCalled();
	expect(process.exit).not.toHaveBeenCalled();
});

describe('validateDatabaseClientEnv', () => {
	test.each(['mssql', 'oracledb', 'oracle'])(
		'refuses the dropped client %j',
		(client) => {
			vi.mocked(useEnv, { partial: true })
				.mockReturnValueOnce({ DB_CLIENT: client });

			validateDatabaseClientEnv(['DB_CLIENT']);

			expect(mockLogger.error).toHaveBeenCalledExactlyOnceWith(
				`"DB_CLIENT" Environment Variable is ${JSON.stringify(client)}, `
					+ 'which this build does not support: use one of pg, '
					+ 'cockroachdb, mysql, sqlite3, redshift.',
			);

			expect(process.exit).toHaveBeenCalledExactlyOnceWith(1);
		},
	);

	test('refuses a dropped client on a named connection', () => {
		vi.mocked(useEnv, { partial: true }).mockReturnValueOnce({
			DB_CLIENT: 'pg',
			DB_CONNECTION_REPORTS_CLIENT: 'mssql',
		});

		validateDatabaseClientEnv(['DB_CLIENT', 'DB_CONNECTION_REPORTS_CLIENT']);

		expect(mockLogger.error).toHaveBeenCalledExactlyOnceWith(
			'"DB_CONNECTION_REPORTS_CLIENT" Environment Variable is "mssql", '
				+ 'which this build does not support: use one of pg, '
				+ 'cockroachdb, mysql, sqlite3, redshift.',
		);

		expect(process.exit).toHaveBeenCalledExactlyOnceWith(1);
	});

	test.each(['pg', 'postgres', 'mysql', 'mysql2', 'sqlite3', 'cockroachdb'])(
		'passes the client %j',
		(client) => {
			vi.mocked(useEnv, { partial: true })
				.mockReturnValueOnce({ DB_CLIENT: client });

			validateDatabaseClientEnv(['DB_CLIENT']);

			expect(mockLogger.error).not.toHaveBeenCalled();
			expect(process.exit).not.toHaveBeenCalled();
		},
	);
});

describe('validateAutoMigrateEnv', () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	test('refuses it in production', () => {
		vi.stubEnv('NODE_ENV', 'production');

		vi.mocked(useEnv, { partial: true }).mockReturnValueOnce({
			EXTENSIONS_AUTO_MIGRATE: true,
			EXTENSIONS_AUTO_RELOAD: true,
		});

		validateAutoMigrateEnv();

		expect(mockLogger.error).toHaveBeenCalledWith(
			'"EXTENSIONS_AUTO_MIGRATE" Environment Variable is true while'
				+ ' NODE_ENV is "production": production runs the migrations of'
				+ ' its bundles with "directus database migrate:latest".',
		);

		expect(process.exit).toHaveBeenCalledWith(1);
	});

	test('refuses it without EXTENSIONS_AUTO_RELOAD', () => {
		vi.stubEnv('NODE_ENV', 'development');

		vi.mocked(useEnv, { partial: true }).mockReturnValueOnce({
			EXTENSIONS_AUTO_MIGRATE: true,
			EXTENSIONS_AUTO_RELOAD: false,
		});

		validateAutoMigrateEnv();

		expect(mockLogger.error).toHaveBeenCalledWith(
			'"EXTENSIONS_AUTO_MIGRATE" Environment Variable is true while'
				+ ' "EXTENSIONS_AUTO_RELOAD" is not: it migrates on the reload a'
				+ ' change in a bundle triggers.',
		);

		expect(process.exit).toHaveBeenCalledWith(1);
	});

	test('takes it in development with EXTENSIONS_AUTO_RELOAD', () => {
		vi.stubEnv('NODE_ENV', 'development');

		vi.mocked(useEnv, { partial: true }).mockReturnValueOnce({
			EXTENSIONS_AUTO_MIGRATE: true,
			EXTENSIONS_AUTO_RELOAD: true,
		});

		validateAutoMigrateEnv();

		expect(mockLogger.error).not.toHaveBeenCalled();
		expect(process.exit).not.toHaveBeenCalled();
	});

	test('takes it off in production', () => {
		vi.stubEnv('NODE_ENV', 'production');

		vi.mocked(useEnv, { partial: true })
			.mockReturnValueOnce({ EXTENSIONS_AUTO_MIGRATE: false });

		validateAutoMigrateEnv();

		expect(mockLogger.error).not.toHaveBeenCalled();
		expect(process.exit).not.toHaveBeenCalled();
	});
});

describe('validateMarketplaceEnabledEnv', () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	test('refuses true in production', () => {
		vi.stubEnv('NODE_ENV', 'production');

		vi.mocked(useEnv, { partial: true })
			.mockReturnValueOnce({ MARKETPLACE_ENABLED: true });

		validateMarketplaceEnabledEnv();

		expect(mockLogger.error).toHaveBeenCalledWith(
			'"MARKETPLACE_ENABLED" Environment Variable is true while NODE_ENV is'
				+ ' "production": production changes its extensions only with a'
				+ ' deploy.',
		);

		expect(process.exit).toHaveBeenCalledWith(1);
	});

	test('refuses true with NODE_ENV unset', () => {
		vi.stubEnv('NODE_ENV', '');

		vi.mocked(useEnv, { partial: true })
			.mockReturnValueOnce({ MARKETPLACE_ENABLED: true });

		validateMarketplaceEnabledEnv();

		expect(mockLogger.error).toHaveBeenCalledWith(
			'"MARKETPLACE_ENABLED" Environment Variable is true while NODE_ENV is'
				+ ' "production": production changes its extensions only with a'
				+ ' deploy.',
		);

		expect(process.exit).toHaveBeenCalledWith(1);
	});

	test('takes false in production', () => {
		vi.stubEnv('NODE_ENV', 'production');

		vi.mocked(useEnv, { partial: true })
			.mockReturnValueOnce({ MARKETPLACE_ENABLED: false });

		validateMarketplaceEnabledEnv();

		expect(process.exit).not.toHaveBeenCalled();
	});

	test('takes true in development', () => {
		vi.stubEnv('NODE_ENV', 'development');

		vi.mocked(useEnv, { partial: true })
			.mockReturnValueOnce({ MARKETPLACE_ENABLED: true });

		validateMarketplaceEnabledEnv();

		expect(process.exit).not.toHaveBeenCalled();
	});
});

describe('validateAuthProvidersEnv', () => {
	test('refuses AUTH_PROVIDERS listing default', () => {
		vi.mocked(useEnv, { partial: true }).mockReturnValue({
			AUTH_PROVIDERS: ['email', 'default'],
			AUTH_EMAIL_PROTOCOL: 'password',
		});

		validateAuthProvidersEnv();

		expect(vi.mocked(mockLogger.error).mock.calls).toEqual([
			[
				'"AUTH_PROVIDERS" lists "default", which this build does not read:'
					+ ' the password login is "email".',
			],
		]);

		expect(process.exit).toHaveBeenCalledExactlyOnceWith(1);
	});

	test('refuses AUTH_PROVIDERS listing mail-link (236 A)', () => {
		vi.mocked(useEnv, { partial: true }).mockReturnValue({
			AUTH_PROVIDERS: ['email', 'mail-link'],
			AUTH_EMAIL_PROTOCOL: 'password',
			AUTH_MAIL_LINK_PROTOCOL: 'openid',
		});

		validateAuthProvidersEnv();

		expect(vi.mocked(mockLogger.error).mock.calls).toEqual([
			[
				'"AUTH_PROVIDERS" lists "mail-link", the kind of the identity a'
					+ ' mailed link writes: name the provider otherwise.',
			],
		]);

		expect(process.exit).toHaveBeenCalledExactlyOnceWith(1);
	});

	test('refuses the AUTH_<P>_DRIVER of upstream, renamed AUTH_<P>_PROTOCOL', () => {
		vi.mocked(useEnv, { partial: true }).mockReturnValue({
			AUTH_PROVIDERS: ['google'],
			AUTH_GOOGLE_DRIVER: 'openid',
		});

		validateAuthProvidersEnv();

		expect(vi.mocked(mockLogger.error).mock.calls).toEqual([
			['"AUTH_GOOGLE_DRIVER" is now "AUTH_GOOGLE_PROTOCOL", rename it.'],
		]);

		expect(process.exit).toHaveBeenCalledExactlyOnceWith(1);
	});

	test('refuses the local protocol, renamed password', () => {
		vi.mocked(useEnv, { partial: true }).mockReturnValue({
			AUTH_PROVIDERS: ['own'],
			AUTH_OWN_PROTOCOL: 'local',
		});

		validateAuthProvidersEnv();

		expect(vi.mocked(mockLogger.error).mock.calls).toEqual([
			[
				'"AUTH_OWN_PROTOCOL" is "local": the protocol is now "password",'
					+ ' rename it.',
			],
		]);

		expect(process.exit).toHaveBeenCalledExactlyOnceWith(1);
	});

	test('refuses the email provider on the local protocol, renamed', () => {
		vi.mocked(useEnv, { partial: true }).mockReturnValue({
			AUTH_PROVIDERS: ['email'],
			AUTH_EMAIL_PROTOCOL: 'local',
		});

		validateAuthProvidersEnv();

		expect(vi.mocked(mockLogger.error).mock.calls).toEqual([
			[
				'"AUTH_EMAIL_PROTOCOL" is "local": the protocol is now "password",'
					+ ' rename it.',
			],
		]);

		expect(process.exit).toHaveBeenCalledExactlyOnceWith(1);
	});

	test('refuses an email provider of another protocol than password', () => {
		vi.mocked(useEnv, { partial: true }).mockReturnValue({
			AUTH_PROVIDERS: ['email'],
			AUTH_EMAIL_PROTOCOL: 'openid',
		});

		validateAuthProvidersEnv();

		expect(vi.mocked(mockLogger.error).mock.calls).toEqual([
			[
				'"AUTH_EMAIL_PROTOCOL" is "openid", which is not "password": the'
					+ ' "email" provider logs in with a password.',
			],
		]);

		expect(process.exit).toHaveBeenCalledExactlyOnceWith(1);
	});

	test('refuses an email provider naming a preset', () => {
		vi.mocked(useEnv, { partial: true }).mockReturnValue({
			AUTH_PROVIDERS: ['email'],
			AUTH_EMAIL_PROTOCOL: 'password',
			AUTH_EMAIL_PRESET: 'google',
		});

		validateAuthProvidersEnv();

		expect(vi.mocked(mockLogger.error).mock.calls).toEqual([
			[
				'"AUTH_EMAIL_PRESET" is "google": the "email" provider logs in with a'
					+ ' password and takes no preset, unset it.',
			],
		]);

		expect(process.exit).toHaveBeenCalledExactlyOnceWith(1);
	});

	test('logs each refusal before one exit', () => {
		vi.mocked(useEnv, { partial: true }).mockReturnValue({
			AUTH_PROVIDERS: ['default', 'own'],
			AUTH_OWN_PROTOCOL: 'local',
		});

		validateAuthProvidersEnv();

		expect(vi.mocked(mockLogger.error).mock.calls).toEqual([
			[
				'"AUTH_PROVIDERS" lists "default", which this build does not read:'
					+ ' the password login is "email".',
			],
			[
				'"AUTH_OWN_PROTOCOL" is "local": the protocol is now "password",'
					+ ' rename it.',
			],
		]);

		expect(process.exit).toHaveBeenCalledExactlyOnceWith(1);
	});

	test('takes the email provider on password and an SSO provider', () => {
		vi.mocked(useEnv, { partial: true }).mockReturnValue({
			AUTH_PROVIDERS: ['email', 'sso'],
			AUTH_EMAIL_PROTOCOL: 'password',
			AUTH_SSO_PROTOCOL: 'openid',
		});

		validateAuthProvidersEnv();

		expect(mockLogger.error).not.toHaveBeenCalled();
		expect(process.exit).not.toHaveBeenCalled();
	});

	// Point 51 A: what an extension registers waits for the extensions
	test('leaves the presets and the protocols to validateAuthProtocolsEnv', () => {
		vi.mocked(useEnv, { partial: true }).mockReturnValue({
			AUTH_PROVIDERS: ['google', 'shop'],
			AUTH_GOOGLE_PROTOCOL: 'kerberos',
			AUTH_SHOP_PRESET: 'shop',
		});

		validateAuthProvidersEnv();

		expect(mockLogger.error).not.toHaveBeenCalled();
		expect(process.exit).not.toHaveBeenCalled();
	});
});

describe('validateAuthProtocolsEnv', () => {
	const unregisterProtocols: (() => void)[] = [];

	beforeAll(() => {
		// The names the protocol registry holds, one no core protocol has
		for (const protocolName of [
			'password',
			'oauth2',
			'openid',
			'ldap',
			'saml',
			'kerberos',
		]) {
			unregisterProtocols.push(registerAuthProtocol(protocolName, {
				protocolClass: vi.fn(),
				createRouter: vi.fn(),
			}));
		}
	});

	afterAll(() => {
		for (const unregisterProtocol of unregisterProtocols.splice(0)) {
			unregisterProtocol();
		}
	});

	test('refuses a listed provider with no protocol (rule 31 A)', () => {
		vi.mocked(useEnv, { partial: true }).mockReturnValue({
			AUTH_PROVIDERS: ['google'],
		});

		validateAuthProtocolsEnv();

		expect(vi.mocked(mockLogger.error).mock.calls).toEqual([
			['AUTH_PROVIDERS lists "google", but "AUTH_GOOGLE_PROTOCOL" is not set.'],
		]);

		expect(process.exit).toHaveBeenCalledExactlyOnceWith(1);
	});

	test('refuses a protocol name no protocol has (rule 30 A)', () => {
		vi.mocked(useEnv, { partial: true }).mockReturnValue({
			AUTH_PROVIDERS: ['google'],
			AUTH_GOOGLE_PROTOCOL: 'OpenID',
		});

		validateAuthProtocolsEnv();

		expect(vi.mocked(mockLogger.error).mock.calls).toEqual([
			[
				'"AUTH_GOOGLE_PROTOCOL" is "OpenID", which no protocol is: use one of'
					+ ' "kerberos", "ldap", "oauth2", "openid", "password", "saml".',
			],
		]);

		expect(process.exit).toHaveBeenCalledExactlyOnceWith(1);
	});

	test('refuses a preset no extension brings (rule 7 A)', () => {
		vi.mocked(useEnv, { partial: true }).mockReturnValue({
			AUTH_PROVIDERS: ['google'],
			AUTH_GOOGLE_PRESET: 'google',
		});

		validateAuthProtocolsEnv();

		expect(vi.mocked(mockLogger.error).mock.calls).toEqual([
			[
				'"AUTH_GOOGLE_PRESET" is "google", which no preset is: no extension'
					+ ' brings one.',
			],
		]);

		expect(process.exit).toHaveBeenCalledExactlyOnceWith(1);
	});

	describe('with the presets of extensions', () => {
		const unregisterPresets: (() => void)[] = [];

		beforeEach(() => {
			unregisterPresets.push(
				registerAuthProviderPreset('google', {
					PROTOCOL: 'openid',
					ISSUER_URL: 'https://accounts.google.com',
					LABEL: 'Google',
				}),
				registerAuthProviderPreset('branded', { LABEL: 'Branded' }),
			);
		});

		afterEach(() => {
			for (const unregisterPreset of unregisterPresets.splice(0)) {
				unregisterPreset();
			}
		});

		test('takes the protocol of the preset alone (rule 7 A)', () => {
			const env = {
				AUTH_PROVIDERS: ['google'],
				AUTH_GOOGLE_PRESET: 'google',
			};

			vi.mocked(useEnv, { partial: true }).mockReturnValue(env);

			validateAuthProtocolsEnv();

			expect(mockLogger.error).not.toHaveBeenCalled();
			expect(process.exit).not.toHaveBeenCalled();

			expect(env).toEqual({
				AUTH_PROVIDERS: ['google'],
				AUTH_GOOGLE_PRESET: 'google',
				AUTH_GOOGLE_PROTOCOL: 'openid',
				AUTH_GOOGLE_ISSUER_URL: 'https://accounts.google.com',
				AUTH_GOOGLE_LABEL: 'Google',
			});
		});

		test('keeps each variable the env sets over the preset (rule 7 A)', () => {
			const env = {
				AUTH_PROVIDERS: ['google'],
				AUTH_GOOGLE_PRESET: 'google',
				AUTH_GOOGLE_PROTOCOL: 'oauth2',
				AUTH_GOOGLE_LABEL: 'Work account',
			};

			vi.mocked(useEnv, { partial: true }).mockReturnValue(env);

			validateAuthProtocolsEnv();

			expect(mockLogger.error).not.toHaveBeenCalled();
			expect(process.exit).not.toHaveBeenCalled();

			expect(env).toEqual({
				AUTH_PROVIDERS: ['google'],
				AUTH_GOOGLE_PRESET: 'google',
				AUTH_GOOGLE_PROTOCOL: 'oauth2',
				AUTH_GOOGLE_ISSUER_URL: 'https://accounts.google.com',
				AUTH_GOOGLE_LABEL: 'Work account',
			});
		});

		test('refuses a preset name no extension brings (rule 7 A)', () => {
			vi.mocked(useEnv, { partial: true }).mockReturnValue({
				AUTH_PROVIDERS: ['google'],
				AUTH_GOOGLE_PRESET: 'gogle',
			});

			validateAuthProtocolsEnv();

			expect(vi.mocked(mockLogger.error).mock.calls).toEqual([
				[
					'"AUTH_GOOGLE_PRESET" is "gogle", which no preset is: use one of'
						+ ' "google", "branded".',
				],
			]);

			expect(process.exit).toHaveBeenCalledExactlyOnceWith(1);
		});

		test('refuses an empty protocol beside a preset (rule 61 B)', () => {
			vi.mocked(useEnv, { partial: true }).mockReturnValue({
				AUTH_PROVIDERS: ['google'],
				AUTH_GOOGLE_PRESET: 'google',
				AUTH_GOOGLE_PROTOCOL: '',
			});

			validateAuthProtocolsEnv();

			expect(vi.mocked(mockLogger.error).mock.calls).toEqual([
				[
					'"AUTH_GOOGLE_PROTOCOL" is empty: unset it to take the protocol'
						+ ' of its preset "google".',
				],
			]);

			expect(process.exit).toHaveBeenCalledExactlyOnceWith(1);
		});

		test('casts the strings of a preset like the env (rule 62 A)', () => {
			unregisterPresets.push(registerAuthProviderPreset('corp', {
				PROTOCOL: 'openid',
				ALLOW_PUBLIC_REGISTRATION: 'false',
				ISSUER_DISCOVERY_MUST_SUCCEED: true,
			}));

			const env = {
				AUTH_PROVIDERS: ['corp'],
				AUTH_CORP_PRESET: 'corp',
			};

			vi.mocked(useEnv, { partial: true }).mockReturnValue(env);

			validateAuthProtocolsEnv();

			expect(mockLogger.error).not.toHaveBeenCalled();
			expect(process.exit).not.toHaveBeenCalled();

			expect(env).toEqual({
				AUTH_PROVIDERS: ['corp'],
				AUTH_CORP_PRESET: 'corp',
				AUTH_CORP_PROTOCOL: 'openid',
				AUTH_CORP_ALLOW_PUBLIC_REGISTRATION: false,
				AUTH_CORP_ISSUER_DISCOVERY_MUST_SUCCEED: true,
			});
		});

		test('refuses a provider neither the env nor its preset protocols', () => {
			vi.mocked(useEnv, { partial: true }).mockReturnValue({
				AUTH_PROVIDERS: ['shop'],
				AUTH_SHOP_PRESET: 'branded',
			});

			validateAuthProtocolsEnv();

			expect(vi.mocked(mockLogger.error).mock.calls).toEqual([
				[
					'AUTH_PROVIDERS lists "shop", but neither "AUTH_SHOP_PROTOCOL"'
						+ ' nor its preset "branded" is set to a protocol.',
				],
			]);

			expect(process.exit).toHaveBeenCalledExactlyOnceWith(1);
		});
	});
});

// cors echoes any request's Origin when `origin` is true, and credentials let
// that origin read with the user's session cookie.
describe('validateCorsOriginEnv', () => {
	test('refuses CORS_ORIGIN true with CORS_CREDENTIALS true', () => {
		vi.mocked(useEnv, { partial: true }).mockReturnValue({
			CORS_ENABLED: true,
			CORS_ORIGIN: true,
			CORS_CREDENTIALS: true,
		});

		validateCorsOriginEnv();

		expect(mockLogger.error).toHaveBeenCalledWith(
			'"CORS_ORIGIN" Environment Variable is true while "CORS_CREDENTIALS"'
				+ ' is true, which lets any site read what a logged-in user reads:'
				+ ' list the allowed origins, or set CORS_CREDENTIALS=false.',
		);

		expect(process.exit).toHaveBeenCalledWith(1);
	});

	// `CORS_ORIGIN=1` casts to the number 1, which cors reads as true.
	test('refuses CORS_ORIGIN 1 with CORS_CREDENTIALS true', () => {
		vi.mocked(useEnv, { partial: true }).mockReturnValue({
			CORS_ENABLED: true,
			CORS_ORIGIN: 1,
			CORS_CREDENTIALS: true,
		});

		validateCorsOriginEnv();

		expect(mockLogger.error).toHaveBeenCalledWith(
			'"CORS_ORIGIN" Environment Variable is 1 while "CORS_CREDENTIALS"'
				+ ' is true, which lets any site read what a logged-in user reads:'
				+ ' list the allowed origins, or set CORS_CREDENTIALS=false.',
		);

		expect(process.exit).toHaveBeenCalledWith(1);
	});

	// cors echoes the Origin for any value but a string, a RegExp or a falsy one,
	// and for a list holding such an item: `CORS_ORIGIN=https://a.example.com,true`
	// casts its `true` to the boolean, which Env's `string[]` leaves out.
	test.each<{ CORS_ORIGIN: unknown; message: string }>([
		{
			CORS_ORIGIN: 2,
			message: '"CORS_ORIGIN" Environment Variable is 2 while'
				+ ' "CORS_CREDENTIALS" is true, which lets any site read what a'
				+ ' logged-in user reads: list the allowed origins, or set'
				+ ' CORS_CREDENTIALS=false.',
		},
		{
			CORS_ORIGIN: {},
			message: '"CORS_ORIGIN" Environment Variable is {} while'
				+ ' "CORS_CREDENTIALS" is true, which lets any site read what a'
				+ ' logged-in user reads: list the allowed origins, or set'
				+ ' CORS_CREDENTIALS=false.',
		},
		{
			CORS_ORIGIN: ['https://a.example.com', true],
			message: '"CORS_ORIGIN" Environment Variable is'
				+ ' ["https://a.example.com",true] while "CORS_CREDENTIALS" is true,'
				+ ' which lets any site read what a logged-in user reads: list the'
				+ ' allowed origins, or set CORS_CREDENTIALS=false.',
		},
		{
			CORS_ORIGIN: ['https://a.example.com', 2],
			message: '"CORS_ORIGIN" Environment Variable is'
				+ ' ["https://a.example.com",2] while "CORS_CREDENTIALS" is true,'
				+ ' which lets any site read what a logged-in user reads: list the'
				+ ' allowed origins, or set CORS_CREDENTIALS=false.',
		},
	])('refuses CORS_ORIGIN $CORS_ORIGIN', ({ CORS_ORIGIN, message }) => {
		vi.mocked(useEnv, { partial: true }).mockReturnValue({
			CORS_ENABLED: true,
			CORS_ORIGIN: CORS_ORIGIN as Env['CORS_ORIGIN'],
			CORS_CREDENTIALS: true,
		});

		validateCorsOriginEnv();

		expect(mockLogger.error).toHaveBeenCalledWith(message);
		expect(process.exit).toHaveBeenCalledWith(1);
	});

	test.each<{
		CORS_ENABLED: boolean;
		CORS_ORIGIN: unknown;
		CORS_CREDENTIALS: boolean;
	}>([
		{ CORS_ENABLED: true, CORS_ORIGIN: 0, CORS_CREDENTIALS: true },
		{ CORS_ENABLED: true, CORS_ORIGIN: false, CORS_CREDENTIALS: true },
		{
			CORS_ENABLED: true,
			CORS_ORIGIN: ['https://a.example.com', 'false'],
			CORS_CREDENTIALS: true,
		},
		{
			CORS_ENABLED: true,
			CORS_ORIGIN: ['https://a.example.com', false, 0],
			CORS_CREDENTIALS: true,
		},
		{ CORS_ENABLED: true, CORS_ORIGIN: 1, CORS_CREDENTIALS: false },
		{ CORS_ENABLED: true, CORS_ORIGIN: true, CORS_CREDENTIALS: false },
		{ CORS_ENABLED: true, CORS_ORIGIN: '*', CORS_CREDENTIALS: true },
		{
			CORS_ENABLED: true,
			CORS_ORIGIN: 'https://app.example.com',
			CORS_CREDENTIALS: true,
		},
		{
			CORS_ENABLED: true,
			CORS_ORIGIN: ['https://a.example.com', 'https://b.example.com'],
			CORS_CREDENTIALS: true,
		},
		{ CORS_ENABLED: false, CORS_ORIGIN: true, CORS_CREDENTIALS: true },
	])('takes %j', (corsEnv) => {
		vi.mocked(useEnv, { partial: true })
			.mockReturnValue(corsEnv as Partial<Env>);

		validateCorsOriginEnv();

		expect(mockLogger.error).not.toHaveBeenCalled();
		expect(process.exit).not.toHaveBeenCalled();
	});
});

describe('validateOutOfScopeFeaturesEnv', () => {
	test('refuses an ldap auth protocol left out of the allowed list', () => {
		vi.mocked(useEnv, { partial: true }).mockReturnValue({
			AUTH_PROVIDERS: ['corp'],
			AUTH_CORP_PROTOCOL: 'ldap',
			OUT_OF_SCOPE_FEATURES_ALLOWED: [],
		});

		validateOutOfScopeFeaturesEnv();

		expect(mockLogger.error).toHaveBeenCalledWith(
			'"AUTH_CORP_PROTOCOL" Environment Variable is "ldap", a feature out of'
				+ ' the tested scope (#619): add "ldap" to'
				+ ' OUT_OF_SCOPE_FEATURES_ALLOWED to run it untested.',
		);

		expect(process.exit).toHaveBeenCalledWith(1);
	});

	test('takes an ldap auth protocol named in the allowed list', () => {
		vi.mocked(useEnv, { partial: true }).mockReturnValue({
			AUTH_PROVIDERS: ['corp'],
			AUTH_CORP_PROTOCOL: 'ldap',
			OUT_OF_SCOPE_FEATURES_ALLOWED: [' ldap'],
		});

		validateOutOfScopeFeaturesEnv();

		expect(mockLogger.error).not.toHaveBeenCalled();
		expect(process.exit).not.toHaveBeenCalled();
	});

	test('takes the password protocol and an empty provider list', () => {
		vi.mocked(useEnv, { partial: true }).mockReturnValue({
			AUTH_PROVIDERS: ['own'],
			AUTH_OWN_PROTOCOL: 'password',
		});

		validateOutOfScopeFeaturesEnv();

		expect(mockLogger.error).not.toHaveBeenCalled();
		expect(process.exit).not.toHaveBeenCalled();
	});

	test('leaves an auth protocol that is no feature to the auth setup', () => {
		vi.mocked(useEnv, { partial: true }).mockReturnValue({
			AUTH_PROVIDERS: ['corp', 'own'],
			AUTH_CORP_PROTOCOL: 'shares',
			AUTH_OWN_PROTOCOL: 'constructor',
			OUT_OF_SCOPE_FEATURES_ALLOWED: [],
		});

		validateOutOfScopeFeaturesEnv();

		expect(mockLogger.error).not.toHaveBeenCalled();
		expect(process.exit).not.toHaveBeenCalled();
	});

	test('refuses the GraphQL websocket on a server serving websockets', () => {
		vi.mocked(useEnv, { partial: true }).mockReturnValue({
			WEBSOCKETS_ENABLED: true,
			WEBSOCKETS_GRAPHQL_ENABLED: true,
			OUT_OF_SCOPE_FEATURES_ALLOWED: [],
		});

		validateOutOfScopeFeaturesEnv();

		expect(mockLogger.error).toHaveBeenCalledWith(
			'"WEBSOCKETS_GRAPHQL_ENABLED" Environment Variable is true, a feature'
				+ ' out of the tested scope (#756): add "websockets-graphql" to'
				+ ' OUT_OF_SCOPE_FEATURES_ALLOWED to run it untested.',
		);

		expect(process.exit).toHaveBeenCalledWith(1);
	});

	test('takes the GraphQL websocket flag on a server without websockets', () => {
		vi.mocked(useEnv, { partial: true }).mockReturnValue({
			WEBSOCKETS_ENABLED: false,
			WEBSOCKETS_GRAPHQL_ENABLED: true,
			OUT_OF_SCOPE_FEATURES_ALLOWED: [],
		});

		validateOutOfScopeFeaturesEnv();

		expect(process.exit).not.toHaveBeenCalled();
	});

	test('logs each refusal before one exit', () => {
		vi.mocked(useEnv, { partial: true }).mockReturnValue({
			EXTENSIONS_AUTO_RELOAD: true,
			OUT_OF_SCOPE_FEATURES_ALLOWED: ['ldapp'],
		});

		validateOutOfScopeFeaturesEnv();

		expect(vi.mocked(mockLogger.error).mock.calls).toEqual([
			[
				'"OUT_OF_SCOPE_FEATURES_ALLOWED" Environment Variable names "ldapp",'
					+ ' which is not one of ldap, saml,'
					+ ' websockets-graphql, extensions-auto-reload, shares,'
					+ ' comments.',
			],
			[
				'"EXTENSIONS_AUTO_RELOAD" Environment Variable is true, a feature'
					+ ' out of the tested scope (#627): add "extensions-auto-reload"'
					+ ' to OUT_OF_SCOPE_FEATURES_ALLOWED to run it untested.',
			],
		]);

		expect(process.exit).toHaveBeenCalledTimes(1);
		expect(process.exit).toHaveBeenCalledWith(1);
	});
});

describe('validateSupportAddressEnv', () => {
	test.each([
		{
			supportAddress: 'hello example.com',
			message: 'SUPPORT_ADDRESS is no email address: "hello example.com"',
		},
		{
			supportAddress: '',
			message: 'SUPPORT_ADDRESS is no email address: ""',
		},
	])('refuses $supportAddress (322 A)', ({ supportAddress, message }) => {
		vi.mocked(useEnv, { partial: true }).mockReturnValue({
			SUPPORT_ADDRESS: supportAddress,
		});

		validateSupportAddressEnv();

		expect(vi.mocked(mockLogger.error).mock.calls).toEqual([[message]]);
		expect(process.exit).toHaveBeenCalledExactlyOnceWith(1);
	});

	test.each([
		{},
		{ SUPPORT_ADDRESS: 'hello@example.com' },
		{ SUPPORT_ADDRESS: 'hello@mail.internal' },
	])('takes %j (322 A)', (supportEnv) => {
		vi.mocked(useEnv, { partial: true }).mockReturnValue(supportEnv);

		validateSupportAddressEnv();

		expect(vi.mocked(mockLogger.error).mock.calls).toEqual([]);
		expect(process.exit).not.toHaveBeenCalled();
	});
});

describe('validateUserPageUrlsEnv', () => {
	test('refuses each page var left unset, one line each, before one exit', () => {
		vi.mocked(useEnv, { partial: true }).mockReturnValue({
			USER_URLS_FALL_BACK_TO_ADMIN: false,
			USER_LOGIN_URL: 'https://front.example.com/login',
		});

		validateUserPageUrlsEnv();

		expect(vi.mocked(mockLogger.error).mock.calls).toEqual([
			[
				'USER_RESET_PASSWORD_URL is required,'
					+ ' or USER_URLS_FALL_BACK_TO_ADMIN: true',
			],
			[
				'USER_VERIFY_EMAIL_URL is required,'
					+ ' or USER_URLS_FALL_BACK_TO_ADMIN: true',
			],
			[
				'USER_ACCEPT_INVITE_URL is required,'
					+ ' or USER_URLS_FALL_BACK_TO_ADMIN: true',
			],
			[
				'USER_ACCOUNT_URL is required,'
					+ ' or USER_URLS_FALL_BACK_TO_ADMIN: true',
			],
		]);

		expect(process.exit).toHaveBeenCalledExactlyOnceWith(1);
	});

	test('refuses a page var set empty', () => {
		vi.mocked(useEnv, { partial: true }).mockReturnValue({
			USER_URLS_FALL_BACK_TO_ADMIN: false,
			USER_RESET_PASSWORD_URL: '',
			USER_VERIFY_EMAIL_URL: 'https://front.example.com/verify-email',
			USER_ACCEPT_INVITE_URL: 'https://front.example.com/accept-invite',
			USER_LOGIN_URL: 'https://front.example.com/login',
			USER_ACCOUNT_URL: 'https://front.example.com/account',
		});

		validateUserPageUrlsEnv();

		expect(vi.mocked(mockLogger.error).mock.calls).toEqual([
			[
				'USER_RESET_PASSWORD_URL is required,'
					+ ' or USER_URLS_FALL_BACK_TO_ADMIN: true',
			],
		]);

		expect(process.exit).toHaveBeenCalledExactlyOnceWith(1);
	});

	test.each([false, true])(
		'refuses a page var that is no http(s) url, switch %s',
		(fallsBackToAdmin) => {
			vi.mocked(useEnv, { partial: true }).mockReturnValue({
				USER_URLS_FALL_BACK_TO_ADMIN: fallsBackToAdmin,
				USER_RESET_PASSWORD_URL: 'front.example.com/reset-password',
				USER_VERIFY_EMAIL_URL: '/verify-email',
				USER_ACCEPT_INVITE_URL: 'https://front.example.com/accept-invite',
				USER_LOGIN_URL: 'https://front.example.com/login',
				USER_ACCOUNT_URL: 'https://front.example.com/account',
			});

			validateUserPageUrlsEnv();

			expect(vi.mocked(mockLogger.error).mock.calls).toEqual([
				[
					'"USER_RESET_PASSWORD_URL" Environment Variable is'
						+ ' "front.example.com/reset-password", which is not an'
						+ ' http(s) url.',
				],
				[
					'"USER_VERIFY_EMAIL_URL" Environment Variable is'
						+ ' "/verify-email", which is not an http(s) url.',
				],
			]);

			expect(process.exit).toHaveBeenCalledExactlyOnceWith(1);
		},
	);

	test('passes every page var set', () => {
		vi.mocked(useEnv, { partial: true }).mockReturnValue({
			USER_URLS_FALL_BACK_TO_ADMIN: false,
			USER_RESET_PASSWORD_URL: 'https://front.example.com/reset-password',
			USER_VERIFY_EMAIL_URL: 'https://front.example.com/verify-email',
			USER_ACCEPT_INVITE_URL: 'https://front.example.com/accept-invite',
			USER_LOGIN_URL: 'https://front.example.com/login',
			USER_ACCOUNT_URL: 'https://front.example.com/account',
		});

		validateUserPageUrlsEnv();

		expect(mockLogger.error).not.toHaveBeenCalled();
		expect(process.exit).not.toHaveBeenCalled();
	});

	test('passes the page vars left unset under the switch', () => {
		vi.mocked(useEnv, { partial: true }).mockReturnValue({
			USER_URLS_FALL_BACK_TO_ADMIN: true,
		});

		validateUserPageUrlsEnv();

		expect(mockLogger.error).not.toHaveBeenCalled();
		expect(process.exit).not.toHaveBeenCalled();
	});
});
