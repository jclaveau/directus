import knex from 'knex';
import { createTracker, MockClient } from 'knex-mock-client';
import { afterEach, expect, test, vi } from 'vitest';
import getDatabase from '../../../database/index.js';
import usersPasswd from './passwd.js';

const mockLogger = vi.hoisted(() => ({ info: vi.fn(), error: vi.fn() }));

vi.mock('../../../database/index.js', () => ({ default: vi.fn() }));
vi.mock('../../../logger/index.js', () => ({ useLogger: () => mockLogger }));

vi.mock('../../../utils/get-schema.js', () => {
	return { getSchema: async () => ({ collections: {}, relations: [] }) };
});

vi.mock('../../../utils/generate-hash.js', () => {
	return { generateHash: async () => 'hashed-pass' };
});

vi.mock('../../../services/users.js', () => {
	return {
		UsersService: vi.fn(function (serviceOptions) {
			return { knex: serviceOptions.knex };
		}),
	};
});

afterEach(() => {
	vi.restoreAllMocks();
	mockLogger.info.mockReset();
	mockLogger.error.mockReset();
});

test('users passwd sets the password of the account of the address', async () => {
	const mockKnex = knex.default({ client: MockClient });
	const dbTracker = createTracker(mockKnex);
	vi.mocked(getDatabase).mockReturnValue(mockKnex);
	const exitSpy = vi.spyOn(process, 'exit').mockReturnValue(undefined as never);

	dbTracker.on.select('directus_user_emails').response([
		{ id: 'email-1', user: 'user-1', address: 'ada@example.com' },
	]);

	dbTracker.on.update('directus_users').response(1);

	await usersPasswd({ email: 'Ada@example.com', password: 'pass-1' });

	expect(dbTracker.history.update.map(({ sql, bindings }) => {
		return { sql, bindings };
	})).toStrictEqual([
		{
			sql: 'update "directus_users" set "password" = ? where "id" = ?',
			bindings: ['hashed-pass', 'user-1'],
		},
	]);

	expect(mockLogger.info.mock.calls).toStrictEqual([
		['Password is updated for user user-1'],
	]);

	expect(exitSpy).toHaveBeenCalledExactlyOnceWith(0);
});

test('users passwd updates nothing for an address no account holds', async () => {
	const mockKnex = knex.default({ client: MockClient });
	const dbTracker = createTracker(mockKnex);
	vi.mocked(getDatabase).mockReturnValue(mockKnex);
	const exitSpy = vi.spyOn(process, 'exit').mockReturnValue(undefined as never);

	dbTracker.on.select('directus_user_emails').response([]);

	await usersPasswd({ email: 'ada@example.com', password: 'pass-1' });

	expect(dbTracker.history.update).toStrictEqual([]);

	expect(mockLogger.error.mock.calls).toStrictEqual([
		['No such user by this email'],
	]);

	expect(exitSpy).toHaveBeenCalledExactlyOnceWith(1);
});
