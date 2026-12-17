import { afterEach, expect, test, vi } from 'vitest';
import { UsersService } from '../../../services/users.js';
import usersCreate from './create.js';

const mockDatabase = vi.hoisted(() => ({ destroy: vi.fn() }));
const createOne = vi.hoisted(() => vi.fn());
const mockLogger = vi.hoisted(() => ({ info: vi.fn(), error: vi.fn() }));

vi.mock('../../../database/index.js', () => ({ default: () => mockDatabase }));
vi.mock('../../../logger/index.js', () => ({ useLogger: () => mockLogger }));

vi.mock('../../../utils/get-schema.js', () => {
	return { getSchema: async () => ({ collections: {}, relations: [] }) };
});

vi.mock('../../../services/users.js', () => {
	return {
		UsersService: vi.fn(function () {
			return { createOne };
		}),
	};
});

afterEach(() => {
	vi.restoreAllMocks();
});

test('users create gives the account its address, primary', async () => {
	createOne.mockResolvedValueOnce('user-1');
	const exitSpy = vi.spyOn(process, 'exit').mockReturnValue(undefined as never);
	const writeSpy = vi.spyOn(process.stdout, 'write').mockReturnValue(true);

	await usersCreate({
		email: 'ada@example.com',
		password: 'pass-1',
		role: 'role-1',
	});

	expect(vi.mocked(UsersService)).toHaveBeenCalledExactlyOnceWith({
		schema: { collections: {}, relations: [] },
		knex: mockDatabase,
	});

	expect(createOne).toHaveBeenCalledExactlyOnceWith({
		emails: [{ address: 'ada@example.com', primary: true }],
		password: 'pass-1',
		role: 'role-1',
		status: 'active',
	});

	expect(writeSpy).toHaveBeenCalledExactlyOnceWith('user-1\n');
	expect(exitSpy).toHaveBeenCalledExactlyOnceWith(0);
});
