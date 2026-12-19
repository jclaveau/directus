import { HitRateLimitError, InvalidCredentialsError } from '@directus/errors';
import { SchemaComposer } from 'graphql-compose';
import { beforeEach, expect, test, vi } from 'vitest';

// graphql-compose requires graphql's CommonJS build while vite hands the source
// the ESM one, so its instanceof checks refuse every type system-global.ts builds.
vi.mock('graphql', async () => {
	const { createRequire } = await import('node:module');

	return createRequire(import.meta.url)('graphql');
});

const logout = vi.fn();
const authenticationLogin = vi.fn();
const verifyPassword = vi.fn();

vi.mock('../../authentication.js', () => {
	return {
		AuthenticationService: vi.fn(function () {
			return { logout, login: authenticationLogin, verifyPassword };
		}),
	};
});

vi.mock('../../../utils/is-directus-jwt.js', () => {
	return {
		default: vi.fn(() => true),
	};
});

vi.mock('../../../utils/jwt.js', () => {
	return {
		verifyAccessJWT: vi.fn(() => ({ session: 'session-id' })),
	};
});

vi.mock('../../../utils/get-secret.js', () => {
	return {
		getSecret: vi.fn(() => 'secret'),
	};
});

const verifyOTP = vi.fn();

vi.mock('../../tfa.js', () => {
	return {
		TFAService: vi.fn(function () {
			return { verifyOTP };
		}),
	};
});

const verifyAddress = vi.fn();

vi.mock('../../address-proofs.js', () => {
	return {
		AddressProofsService: vi.fn(function () {
			return { verifyAddress };
		}),
	};
});

const registerUser = vi.fn();

vi.mock('../../users.js', () => {
	return {
		UsersService: vi.fn(function () {
			return { registerUser };
		}),
	};
});

const consumeBudget = vi.fn();

vi.mock('../../../middleware/rate-limiter-registration.js', () => {
	return { rateLimiter: { consume: consumeBudget } };
});

const spendAuthBudget = vi.fn();

vi.mock('../../../middleware/rate-limiter-auth.js', () => {
	return { spendAuthBudget };
});

vi.mock('../../../utils/get-ip-from-req.js', () => {
	return { getIPFromReq: vi.fn((request) => request.ip ?? null) };
});

vi.mock('../../../middleware/respond.js', () => ({ respond: vi.fn() }));

const { globalResolvers } = await import('./system-global.js');

const {
	REFRESH_COOKIE_OPTIONS,
	SESSION_COOKIE_OPTIONS,
} = await import('../../../constants.js');

const { AddressProofsService } = await import('../../address-proofs.js');

beforeEach(() => vi.clearAllMocks());

test('auth_logout in cookie mode clears both cookies it was sent', async () => {
	const schemaComposer = new SchemaComposer();
	const clearCookie = vi.fn();

	// as any: the stubs carry only what the resolvers read
	globalResolvers({ schema: {} } as any, schemaComposer as any);

	// as any: the resolve info is not read
	const resolved = await schemaComposer.Mutation.getFieldConfig(
		'auth_logout',
	).resolve!(
		undefined,
		{ mode: 'cookie' },
		{
			req: {
				cookies: {
					directus_refresh_token: 'refresh-token',
					directus_session_token: 'session-token',
				},
				get: vi.fn(),
			},
			res: { clearCookie },
		},
		{} as any,
	);

	expect(resolved).toBe(true);
	expect(logout).toHaveBeenCalledWith('refresh-token');

	expect(clearCookie.mock.calls).toEqual([
		['directus_refresh_token', REFRESH_COOKIE_OPTIONS],
		['directus_session_token', SESSION_COOKIE_OPTIONS],
	]);
});

test('auth_logout in session mode ends the session of its cookie', async () => {
	const schemaComposer = new SchemaComposer();
	const clearCookie = vi.fn();

	// as any: the stubs carry only what the resolvers read
	globalResolvers({ schema: {} } as any, schemaComposer as any);

	// as any: the resolve info is not read
	const resolved = await schemaComposer.Mutation.getFieldConfig(
		'auth_logout',
	).resolve!(
		undefined,
		{ mode: 'session' },
		{
			req: {
				cookies: { directus_session_token: 'session-token' },
				get: vi.fn(),
			},
			res: { clearCookie },
		},
		{} as any,
	);

	expect(resolved).toBe(true);
	expect(logout).toHaveBeenCalledWith('session-id');

	expect(clearCookie.mock.calls).toEqual([
		['directus_session_token', SESSION_COOKIE_OPTIONS],
	]);
});

test('users_register registers with the ip of the request (302 B)', async () => {
	const schemaComposer = new SchemaComposer();

	// as any: the stubs carry only what the resolvers read
	globalResolvers({
		accountability: { user: 'u-1' },
		schema: { collections: {}, relations: [] },
	} as any, schemaComposer as any);

	// as any: the resolve info is not read
	const resolved = await schemaComposer.Mutation.getFieldConfig(
		'users_register',
	).resolve!(
		undefined,
		{ email: 'ada@example.com', password: 'pass-1' },
		{ req: { ip: '203.0.113.7' } },
		{} as any,
	);

	expect(resolved).toBe(true);

	expect(registerUser.mock.calls).toStrictEqual([[
		{
			email: 'ada@example.com',
			password: 'pass-1',
			verification_url: undefined,
			first_name: undefined,
			last_name: undefined,
		},
		'203.0.113.7',
	]]);
});

test('users_register_verify takes the password (185 A)', async () => {
	const schemaComposer = new SchemaComposer();

	// as any: the stubs carry only what the resolvers read
	globalResolvers({
		accountability: { user: 'u-1' },
		schema: { collections: {}, relations: [] },
	} as any, schemaComposer as any);

	// as any: the resolve info is not read
	const resolved = await schemaComposer.Mutation.getFieldConfig(
		'users_register_verify',
	).resolve!(
		undefined,
		{ token: 'mailed-token', password: 'pass-1' },
		{ req: { ip: '10.0.0.7' } },
		{} as any,
	);

	expect(resolved).toBe(true);

	// 7 A: the login budget, as REST spends it
	expect(spendAuthBudget.mock.calls).toStrictEqual([
		[{ ip: '10.0.0.7' }, undefined],
	]);

	expect(consumeBudget.mock.calls).toStrictEqual([]);

	expect(vi.mocked(AddressProofsService).mock.calls).toStrictEqual([
		[{
			accountability: { user: 'u-1' },
			schema: { collections: {}, relations: [] },
		}],
	]);

	expect(verifyAddress.mock.calls).toStrictEqual([['mailed-token', 'pass-1']]);
});

test('users_register_verify takes the session (185 A)', async () => {
	const schemaComposer = new SchemaComposer();

	// as any: the stubs carry only what the resolvers read
	globalResolvers({
		accountability: { user: 'u-1' },
		schema: { collections: {}, relations: [] },
	} as any, schemaComposer as any);

	// as any: the resolve info is not read
	const resolved = await schemaComposer.Mutation.getFieldConfig(
		'users_register_verify',
	).resolve!(
		undefined,
		{ token: 'mailed-token' },
		{ req: {} },
		{} as any,
	);

	expect(resolved).toBe(true);
	expect(spendAuthBudget.mock.calls).toStrictEqual([[{}, undefined]]);
	expect(consumeBudget.mock.calls).toStrictEqual([]);

	expect(vi.mocked(AddressProofsService).mock.calls).toStrictEqual([
		[{
			accountability: { user: 'u-1' },
			schema: { collections: {}, relations: [] },
		}],
	]);

	expect(verifyAddress.mock.calls).toStrictEqual([['mailed-token', null]]);
});

test('users_register_verify spends no budget without a request', async () => {
	const schemaComposer = new SchemaComposer();

	// as any: the stubs carry only what the resolvers read
	globalResolvers({
		accountability: { user: 'u-1' },
		schema: { collections: {}, relations: [] },
	} as any, schemaComposer as any);

	// as any: the resolve info is not read
	const resolved = await schemaComposer.Mutation.getFieldConfig(
		'users_register_verify',
	).resolve!(
		undefined,
		{ token: 'mailed-token' },
		{},
		{} as any,
	);

	expect(resolved).toBe(true);
	expect(spendAuthBudget.mock.calls).toStrictEqual([]);
	expect(consumeBudget.mock.calls).toStrictEqual([]);

	expect(vi.mocked(AddressProofsService).mock.calls).toStrictEqual([
		[{
			accountability: { user: 'u-1' },
			schema: { collections: {}, relations: [] },
		}],
	]);

	expect(verifyAddress.mock.calls).toStrictEqual([['mailed-token', null]]);
});

test('users_register_verify verifies nothing past the login budget', async () => {
	spendAuthBudget.mockRejectedValueOnce(new HitRateLimitError({
		limit: 5,
		reset: new Date(0),
	}));

	const schemaComposer = new SchemaComposer();

	// as any: the stubs carry only what the resolvers read
	globalResolvers({ schema: {} } as any, schemaComposer as any);

	// as any: the resolve info is not read
	await expect(schemaComposer.Mutation.getFieldConfig(
		'users_register_verify',
	).resolve!(
		undefined,
		{ token: 'mailed-token' },
		{ req: { ip: '10.0.0.7' } },
		{} as any,
	)).rejects.toStrictEqual(new HitRateLimitError({
		limit: 5,
		reset: new Date(0),
	}));

	expect(verifyAddress).not.toHaveBeenCalled();
});

test('auth_login checks no password past the login budget (5 A)', async () => {
	spendAuthBudget.mockRejectedValueOnce(new HitRateLimitError({
		limit: 1,
		reset: new Date(0),
	}));

	const schemaComposer = new SchemaComposer();

	// as any: the stubs carry only what the resolvers read
	globalResolvers({ schema: {} } as any, schemaComposer as any);

	// as any: the resolve info is not read
	await expect(schemaComposer.Mutation.getFieldConfig('auth_login').resolve!(
		undefined,
		{ email: 'ann@example.com', password: 'guess-1' },
		{ req: { ip: '10.0.0.7' }, res: { statusCode: 200 } },
		{} as any,
	)).rejects.toStrictEqual(new HitRateLimitError({
		limit: 1,
		reset: new Date(0),
	}));

	expect(spendAuthBudget.mock.calls).toStrictEqual([
		[{ ip: '10.0.0.7' }, { statusCode: 200 }],
	]);

	expect(authenticationLogin).not.toHaveBeenCalled();
});

test('auth_login spends no budget without a request', async () => {
	authenticationLogin.mockRejectedValueOnce(new InvalidCredentialsError());

	const schemaComposer = new SchemaComposer();

	// as any: the stubs carry only what the resolvers read
	globalResolvers({ schema: {} } as any, schemaComposer as any);

	// as any: the resolve info is not read
	await expect(schemaComposer.Mutation.getFieldConfig('auth_login').resolve!(
		undefined,
		{ email: 'ann@example.com', password: 'guess-1' },
		{},
		{} as any,
	)).rejects.toStrictEqual(new InvalidCredentialsError());

	expect(spendAuthBudget.mock.calls).toStrictEqual([]);
});

test('users_me_tfa_generate checks no password past the budget (6 A)', async () => {
	spendAuthBudget.mockRejectedValueOnce(new HitRateLimitError({
		limit: 1,
		reset: new Date(0),
	}));

	const schemaComposer = new SchemaComposer();

	// as any: the stubs carry only what the resolvers read
	globalResolvers({
		accountability: { user: 'u-1' },
		schema: {},
	} as any, schemaComposer as any);

	// as any: the resolve info is not read
	await expect(schemaComposer.Mutation.getFieldConfig(
		'users_me_tfa_generate',
	).resolve!(
		undefined,
		{ password: 'guess-1' },
		{ req: { ip: '10.0.0.7' } },
		{} as any,
	)).rejects.toStrictEqual(new HitRateLimitError({
		limit: 1,
		reset: new Date(0),
	}));

	expect(spendAuthBudget.mock.calls).toStrictEqual([
		[{ ip: '10.0.0.7' }, undefined],
	]);

	expect(verifyPassword).not.toHaveBeenCalled();
});

test('users_me_tfa_generate spends no budget without a request', async () => {
	const schemaComposer = new SchemaComposer();

	// as any: the stubs carry only what the resolvers read
	globalResolvers({ schema: {} } as any, schemaComposer as any);

	// as any: the resolve info is not read
	const resolvedPayload = await schemaComposer.Mutation.getFieldConfig(
		'users_me_tfa_generate',
	).resolve!(undefined, { password: 'guess-1' }, {}, {} as any);

	expect(resolvedPayload).toBe(null);
	expect(spendAuthBudget.mock.calls).toStrictEqual([]);
});

test('users_me_tfa_disable checks no OTP past the login budget (6 A)', async () => {
	spendAuthBudget.mockRejectedValueOnce(new HitRateLimitError({
		limit: 1,
		reset: new Date(0),
	}));

	const schemaComposer = new SchemaComposer();

	// as any: the stubs carry only what the resolvers read
	globalResolvers({
		accountability: { user: 'u-1' },
		schema: {},
	} as any, schemaComposer as any);

	// as any: the resolve info is not read
	await expect(schemaComposer.Mutation.getFieldConfig(
		'users_me_tfa_disable',
	).resolve!(
		undefined,
		{ otp: '000000' },
		{ req: { ip: '10.0.0.7' } },
		{} as any,
	)).rejects.toStrictEqual(new HitRateLimitError({
		limit: 1,
		reset: new Date(0),
	}));

	expect(spendAuthBudget.mock.calls).toStrictEqual([
		[{ ip: '10.0.0.7' }, undefined],
	]);

	expect(verifyOTP).not.toHaveBeenCalled();
});

test('users_me_tfa_disable spends no budget without a request', async () => {
	const schemaComposer = new SchemaComposer();

	// as any: the stubs carry only what the resolvers read
	globalResolvers({ schema: {} } as any, schemaComposer as any);

	// as any: the resolve info is not read
	const resolvedPayload = await schemaComposer.Mutation.getFieldConfig(
		'users_me_tfa_disable',
	).resolve!(undefined, { otp: '000000' }, {}, {} as any);

	expect(resolvedPayload).toBe(null);
	expect(spendAuthBudget.mock.calls).toStrictEqual([]);
});

test('users_me_tfa_generate spends the budget logged out (6 A)', async () => {
	const schemaComposer = new SchemaComposer();

	// as any: the stubs carry only what the resolvers read
	globalResolvers({ schema: {} } as any, schemaComposer as any);

	// as any: the resolve info is not read
	const resolvedPayload = await schemaComposer.Mutation.getFieldConfig(
		'users_me_tfa_generate',
	).resolve!(
		undefined,
		{ password: 'guess-1' },
		{ req: { ip: '10.0.0.7' } },
		{} as any,
	);

	expect(resolvedPayload).toBe(null);

	expect(spendAuthBudget.mock.calls).toStrictEqual([
		[{ ip: '10.0.0.7' }, undefined],
	]);
});

test('users_me_tfa_disable spends the budget logged out (6 A)', async () => {
	const schemaComposer = new SchemaComposer();

	// as any: the stubs carry only what the resolvers read
	globalResolvers({ schema: {} } as any, schemaComposer as any);

	// as any: the resolve info is not read
	const resolvedPayload = await schemaComposer.Mutation.getFieldConfig(
		'users_me_tfa_disable',
	).resolve!(
		undefined,
		{ otp: '000000' },
		{ req: { ip: '10.0.0.7' } },
		{} as any,
	);

	expect(resolvedPayload).toBe(null);

	expect(spendAuthBudget.mock.calls).toStrictEqual([
		[{ ip: '10.0.0.7' }, undefined],
	]);
});

test('utils_hash_verify refuses a hash above the instance costs', async () => {
	const schemaComposer = new SchemaComposer();

	// as any: the stubs carry only what the resolvers read
	globalResolvers({ schema: {} } as any, schemaComposer as any);

	// as any: neither the context nor the resolve info is read
	const resolving = schemaComposer.Mutation.getFieldConfig(
		'utils_hash_verify',
	).resolve!(
		undefined,
		{
			string: 'any',
			hash: '$argon2id$v=19$m=65536,p=5,t=3$c2FsdHNhbHRzYWx0$aGFzaA',
		},
		{} as any,
		{} as any,
	);

	await expect(resolving).rejects.toThrow(
		'Invalid payload. "hash" asks p=5, above this instance\'s'
		+ ' HASH_PARALLELISM 4.',
	);
});

test('utils_hash_verify refuses a non-hash string as the REST route', async () => {
	const schemaComposer = new SchemaComposer();

	// as any: the stubs carry only what the resolvers read
	globalResolvers({ schema: {} } as any, schemaComposer as any);

	// as any: neither the context nor the resolve info is read
	const resolving = schemaComposer.Mutation.getFieldConfig(
		'utils_hash_verify',
	).resolve!(
		undefined,
		{ string: 'any', hash: 'not-a-hash' },
		{} as any,
		{} as any,
	);

	await expect(resolving).rejects.toThrow(
		'Invalid payload. Invalid "hash" or "string".',
	);
});

test('utils_hash_verify answers true for the string of a hash', async () => {
	const schemaComposer = new SchemaComposer();

	// as any: the stubs carry only what the resolvers read
	globalResolvers({ schema: {} } as any, schemaComposer as any);

	// as any: neither the context nor the resolve info is read
	const resolving = schemaComposer.Mutation.getFieldConfig(
		'utils_hash_verify',
	).resolve!(
		undefined,
		{
			string: 'right',
			hash: '$argon2id$v=19$m=65536,p=4,t=3$WJ6l53uCIZGGFHndoSEjqQ$'
				+ 'bB+ZhLOr7287b0C3DtizRV2OgBkNps9Puu5qaMY6U78',
		},
		{} as any,
		{} as any,
	);

	await expect(resolving).resolves.toBe(true);
});
