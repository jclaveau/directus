import { InvalidCredentialsError } from '@directus/errors';
import knex from 'knex';
import { MockClient } from 'knex-mock-client';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { fetchPasswordLoginIdentity } from '../utils/user-identities.js';
import { PasswordAuthDriver } from './password.js';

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

describe('PasswordAuthDriver', () => {
	test('getIdentity answers the email identity', async () => {
		vi.mocked(fetchPasswordLoginIdentity).mockResolvedValue({
			id: 'identity-1',
			user: 'user-id-1',
			kind: 'email',
			value: 'ada@example.com',
		} as any);

		const passwordDriver = new PasswordAuthDriver(
			{ knex: db, schema: {} as any },
			{},
		);

		await expect(passwordDriver.getIdentity(
			{ email: 'ada@example.com' },
			{ purpose: 'login', linkUser: null },
		)).resolves.toStrictEqual({
			id: 'identity-1',
			user: 'user-id-1',
			kind: 'email',
			value: 'ada@example.com',
		});

		expect(fetchPasswordLoginIdentity)
			.toHaveBeenCalledWith(db, 'ada@example.com');
	});

	test('refuses a payload without email before any lookup', async () => {
		const passwordDriver = new PasswordAuthDriver(
			{ knex: db, schema: {} as any },
			{},
		);

		await expect(passwordDriver.getIdentity({}, {
			purpose: 'login',
			linkUser: null,
		})).rejects.toStrictEqual(new InvalidCredentialsError());

		expect(fetchPasswordLoginIdentity).not.toHaveBeenCalled();
	});

	test('logs in with an email identity, whatever its name', () => {
		const passwordDriver = new PasswordAuthDriver(
			{ knex: db, schema: {} as any },
			{ provider: 'staff' },
		);

		expect(passwordDriver.identityKind).toBe('email');
	});

	test('leaves a driver extending it the kind of its provider', () => {
		class ExtendingDriver extends PasswordAuthDriver {}

		const extendingDriver = new ExtendingDriver(
			{ knex: db, schema: {} as any },
			{ provider: 'github' },
		);

		expect(extendingDriver.identityKind).toBe('github');
	});

	test('refuses an email no identity holds', async () => {
		vi.mocked(fetchPasswordLoginIdentity).mockResolvedValue(undefined);

		const passwordDriver = new PasswordAuthDriver(
			{ knex: db, schema: {} as any },
			{},
		);

		await expect(passwordDriver.getIdentity(
			{ email: 'nobody@example.com' },
			{ purpose: 'login', linkUser: null },
		)).rejects.toStrictEqual(new InvalidCredentialsError());
	});
});
