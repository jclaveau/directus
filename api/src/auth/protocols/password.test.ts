import { InvalidCredentialsError } from '@directus/errors';
import knex from 'knex';
import { MockClient } from 'knex-mock-client';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { UserIdentitiesService } from '../../services/user-identities.js';
import { PasswordAuthProtocol } from './password.js';

vi.mock('../../auth.js', () => ({ getAuthProvider: vi.fn() }));

vi.mock('../../services/authentication.js', () => {
	return { AuthenticationService: vi.fn() };
});

vi.mock('../../middleware/respond.js', () => ({ respond: vi.fn() }));

const { readPasswordLoginIdentity } = vi.hoisted(() => {
	return { readPasswordLoginIdentity: vi.fn() };
});

vi.mock('../../services/user-identities.js', () => {
	return {
		UserIdentitiesService: vi.fn(function () {
			return { readPasswordLoginIdentity };
		}),
	};
});

const db = knex.default({ client: MockClient });

afterEach(() => {
	vi.clearAllMocks();
});

describe('PasswordAuthProtocol', () => {
	test('getIdentity answers the email identity', async () => {
		readPasswordLoginIdentity.mockResolvedValue({
			id: 'identity-1',
			user: 'user-id-1',
			kind: 'email',
			value: 'ada@example.com',
		} as any);

		const passwordProtocol = new PasswordAuthProtocol(
			{ knex: db, schema: {} as any },
			{},
		);

		await expect(passwordProtocol.getIdentity(
			{ email: 'ada@example.com' },
			{ purpose: 'login', linkUserId: null },
		)).resolves.toStrictEqual({
			id: 'identity-1',
			user: 'user-id-1',
			kind: 'email',
			value: 'ada@example.com',
		});

		expect(UserIdentitiesService).toHaveBeenCalledWith({
			knex: db,
			schema: {},
		});

		expect(readPasswordLoginIdentity).toHaveBeenCalledWith('ada@example.com');
	});

	test('refuses a payload without email before any lookup', async () => {
		const passwordProtocol = new PasswordAuthProtocol(
			{ knex: db, schema: {} as any },
			{},
		);

		await expect(passwordProtocol.getIdentity({}, {
			purpose: 'login',
			linkUserId: null,
		})).rejects.toStrictEqual(new InvalidCredentialsError());

		expect(readPasswordLoginIdentity).not.toHaveBeenCalled();
	});

	test('logs in with an email identity, whatever its name', () => {
		const passwordProtocol = new PasswordAuthProtocol(
			{ knex: db, schema: {} as any },
			{ provider: 'staff' },
		);

		expect(passwordProtocol.identityKind).toBe('email');
	});

	test('leaves a protocol extending it the kind of its provider', () => {
		class ExtendingProtocol extends PasswordAuthProtocol {}

		const extendingProtocol = new ExtendingProtocol(
			{ knex: db, schema: {} as any },
			{ provider: 'github' },
		);

		expect(extendingProtocol.identityKind).toBe('github');
	});

	test('refuses an email no identity holds', async () => {
		readPasswordLoginIdentity.mockResolvedValue(undefined);

		const passwordProtocol = new PasswordAuthProtocol(
			{ knex: db, schema: {} as any },
			{},
		);

		await expect(passwordProtocol.getIdentity(
			{ email: 'nobody@example.com' },
			{ purpose: 'login', linkUserId: null },
		)).rejects.toStrictEqual(new InvalidCredentialsError());
	});
});
