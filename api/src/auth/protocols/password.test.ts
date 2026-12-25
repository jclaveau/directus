import { InvalidCredentialsError } from '@directus/errors';
import knex from 'knex';
import { MockClient } from 'knex-mock-client';
import { afterEach, describe, expect, test, vi } from 'vitest';
import checkAuthRateLimit from '../../middleware/rate-limiter-auth.js';
import { fetchEmailByAddress } from '../utils/stored-user-emails.js';
import { createPasswordAuthRouter, PasswordAuthProtocol } from './password.js';

vi.mock('../../auth.js', () => ({ getAuthProvider: vi.fn() }));

vi.mock('../../services/authentication.js', () => {
	return { AuthenticationService: vi.fn() };
});

vi.mock('../../middleware/respond.js', () => ({ respond: vi.fn() }));
vi.mock('../../middleware/rate-limiter-auth.js', () => ({ default: vi.fn() }));
vi.mock('../utils/stored-user-emails.js', () => ({ fetchEmailByAddress: vi.fn() }));

const db = knex.default({ client: MockClient });

afterEach(() => {
	vi.resetAllMocks();
});

describe('PasswordAuthProtocol', () => {
	test('logs in to the account of an address, without identity', async () => {
		vi.mocked(fetchEmailByAddress).mockResolvedValueOnce({
			id: 'email-1',
			user: 'ada',
			address: 'ada@example.com',
		} as any);

		const passwordProtocol = new PasswordAuthProtocol(
			{ knex: db, schema: {} as any },
			{},
		);

		await expect(passwordProtocol.getLoginAccount(
			{ email: 'ada@example.com' },
			{ purpose: 'login', accountUserId: null },
		)).resolves.toStrictEqual({ userId: 'ada', identity: null });

		expect(vi.mocked(fetchEmailByAddress).mock.calls).toStrictEqual([
			[db, 'ada@example.com'],
		]);
	});

	test('refuses a payload without email before any lookup', async () => {
		const passwordProtocol = new PasswordAuthProtocol(
			{ knex: db, schema: {} as any },
			{},
		);

		await expect(passwordProtocol.getLoginAccount({}, {
			purpose: 'login',
			accountUserId: null,
		})).rejects.toStrictEqual(new InvalidCredentialsError());

		expect(fetchEmailByAddress).not.toHaveBeenCalled();
	});

	test('logs in with an email identity, whatever its name', () => {
		const passwordProtocol = new PasswordAuthProtocol(
			{ knex: db, schema: {} as any },
			{ provider: 'staff' },
		);

		expect(passwordProtocol.identityKind).toBe('email');
	});

	test('leaves a protocol extending it its kind and its login', async () => {
		class ExtendingProtocol extends PasswordAuthProtocol {
			override async getIdentity(): Promise<any> {
				return { id: 'identity-1', user: 7, kind: 'github' };
			}
		}

		const extendingProtocol = new ExtendingProtocol(
			{ knex: db, schema: {} as any },
			{ provider: 'github' },
		);

		expect(extendingProtocol.identityKind).toBe('github');

		await expect(extendingProtocol.getLoginAccount(
			{ email: 'ada@example.com' },
			{ purpose: 'login', accountUserId: null },
		)).resolves.toStrictEqual({
			userId: '7',
			identity: { id: 'identity-1', user: 7, kind: 'github' },
		});

		expect(fetchEmailByAddress).not.toHaveBeenCalled();
	});

	test('refuses an email no account holds', async () => {
		vi.mocked(fetchEmailByAddress).mockResolvedValueOnce(undefined);

		const passwordProtocol = new PasswordAuthProtocol(
			{ knex: db, schema: {} as any },
			{},
		);

		await expect(passwordProtocol.getLoginAccount(
			{ email: 'nobody@example.com' },
			{ purpose: 'login', accountUserId: null },
		)).rejects.toStrictEqual(new InvalidCredentialsError());
	});

	test('finds no identity of a password account (168 A)', async () => {
		const passwordProtocol = new PasswordAuthProtocol(
			{ knex: db, schema: {} as any },
			{},
		);

		await expect(passwordProtocol.getIdentity(
			{ email: 'ada@example.com' },
			{ purpose: 'login', accountUserId: null },
		)).rejects.toStrictEqual(new InvalidCredentialsError());
	});
});

test('the login spends the auth budget first (5 A)', () => {
	const loginRoute = createPasswordAuthRouter('email').stack[0]!.route!;

	expect(loginRoute.stack[0]!.handle).toBe(checkAuthRateLimit);
});
