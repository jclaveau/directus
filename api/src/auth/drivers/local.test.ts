import { InvalidCredentialsError } from '@directus/errors';
import knex from 'knex';
import { MockClient } from 'knex-mock-client';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { fetchPasswordLoginIdentity } from '../utils/user-identities.js';
import { LocalAuthDriver } from './local.js';

vi.mock('../../auth.js', () => ({ getAuthProvider: vi.fn() }));

vi.mock('../../services/authentication.js', () => {
	return { AuthenticationService: vi.fn() };
});

vi.mock('../../middleware/respond.js', () => ({ respond: vi.fn() }));

vi.mock('../utils/user-identities.js', async (importOriginal) => {
	return {
		...(await importOriginal<object>()),
		fetchPasswordLoginIdentity: vi.fn(),
	};
});

const db = knex.default({ client: MockClient });

afterEach(() => {
	vi.clearAllMocks();
});

describe('LocalAuthDriver', () => {
	test('getIdentity answers the password identity', async () => {
		vi.mocked(fetchPasswordLoginIdentity).mockResolvedValue({
			id: 'identity-1',
			user: 'user-id-1',
			kind: 'password',
			value: 'ada@example.com',
		} as any);

		const localDriver = new LocalAuthDriver({ knex: db, schema: {} as any }, {});

		await expect(localDriver.getIdentity(
			{ email: 'ada@example.com' },
			{ purpose: 'login', linkUser: null },
		)).resolves.toStrictEqual({
			id: 'identity-1',
			user: 'user-id-1',
			kind: 'password',
			value: 'ada@example.com',
		});

		expect(fetchPasswordLoginIdentity)
			.toHaveBeenCalledWith(db, 'ada@example.com');
	});

	test('refuses a payload without email before any lookup', async () => {
		const localDriver = new LocalAuthDriver({ knex: db, schema: {} as any }, {});

		await expect(localDriver.getIdentity({}, {
			purpose: 'login',
			linkUser: null,
		})).rejects.toStrictEqual(new InvalidCredentialsError());

		expect(fetchPasswordLoginIdentity).not.toHaveBeenCalled();
	});

	test('logs in with a password identity, whatever its name', () => {
		const localDriver = new LocalAuthDriver(
			{ knex: db, schema: {} as any },
			{ provider: 'staff' },
		);

		expect(localDriver.identityKind).toBe('password');
	});

	test('leaves a driver extending it the kind of its provider', () => {
		class ExtendingDriver extends LocalAuthDriver {}

		const extendingDriver = new ExtendingDriver(
			{ knex: db, schema: {} as any },
			{ provider: 'github' },
		);

		expect(extendingDriver.identityKind).toBe('github');
	});

	test('refuses an email no identity holds', async () => {
		vi.mocked(fetchPasswordLoginIdentity).mockResolvedValue(undefined);

		const localDriver = new LocalAuthDriver({ knex: db, schema: {} as any }, {});

		await expect(localDriver.getIdentity(
			{ email: 'nobody@example.com' },
			{ purpose: 'login', linkUser: null },
		)).rejects.toStrictEqual(new InvalidCredentialsError());
	});
});
