import { expect, test, vi } from 'vitest';
import bootstrap from './index.js';

const mockEnv = vi.hoisted(() => {
	return { ADMIN_EMAIL: 'ada@example.com', ADMIN_PASSWORD: 'pass-1' };
});

const createUser = vi.hoisted(() => vi.fn());

vi.mock('@directus/env', () => ({ useEnv: () => mockEnv }));

vi.mock('../../../database/index.js', () => {
	return {
		default: () => ({ destroy: vi.fn() }),
		hasDatabaseConnection: async () => true,
		isInstalled: async () => false,
		validateDatabaseConnection: vi.fn(),
	};
});

vi.mock('../../../database/seeds/run.js', () => ({ default: vi.fn() }));
vi.mock('../../utils/migrate-latest.js', () => ({ migrateLatest: vi.fn() }));

vi.mock('../../../logger/index.js', () => {
	return { useLogger: () => ({ info: vi.fn() }) };
});

vi.mock('../../../utils/get-schema.js', () => {
	return { getSchema: async () => ({ collections: {}, relations: [] }) };
});

vi.mock('../../../services/access.js', () => {
	return {
		AccessService: vi.fn(function () {
			return { createOne: async () => 'access-1' };
		}),
	};
});

vi.mock('../../../services/policies.js', () => {
	return {
		PoliciesService: vi.fn(function () {
			return { createOne: async () => 'policy-1' };
		}),
	};
});

vi.mock('../../../services/roles.js', () => {
	return {
		RolesService: vi.fn(function () {
			return { createOne: async () => 'role-1' };
		}),
	};
});

vi.mock('../../../services/settings.js', () => ({ SettingsService: vi.fn() }));

vi.mock('../../../services/users.js', () => {
	return {
		UsersService: vi.fn(function () {
			return { createOne: createUser };
		}),
	};
});

test('bootstrap gives the first admin the ADMIN_EMAIL address', async () => {
	const exitSpy = vi.spyOn(process, 'exit').mockReturnValue(undefined as never);

	await bootstrap({});

	expect(createUser.mock.calls).toStrictEqual([
		[{
			status: 'active',
			first_name: 'Admin',
			last_name: 'User',
			emails: [{ address: 'ada@example.com', primary: true }],
			password: 'pass-1',
			token: null,
			role: 'role-1',
		}],
	]);

	expect(exitSpy).toHaveBeenCalledExactlyOnceWith(0);
});
