import inquirer from 'inquirer';
import knex from 'knex';
import { createTracker, MockClient } from 'knex-mock-client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import createDBConnection from '../../utils/create-db-connection.js';
import initProject from './index.js';

vi.mock('inquirer', () => ({ default: { prompt: vi.fn() } }));
vi.mock('execa', () => ({ execa: vi.fn() }));
vi.mock('ora', () => ({ default: () => ({ start: () => ({ stop: vi.fn() }) }) }));
vi.mock('../../../database/migrations/run.js', () => ({ default: vi.fn() }));
vi.mock('../../../database/seeds/run.js', () => ({ default: vi.fn() }));
vi.mock('../../utils/create-db-connection.js', () => ({ default: vi.fn() }));
vi.mock('../../utils/create-env/index.js', () => ({ default: vi.fn() }));

vi.mock('../../../utils/generate-hash.js', () => {
	return { generateHash: async () => 'hashed-pass' };
});

beforeEach(() => {
	// The database client waits on real timers
	vi.useFakeTimers({
		now: new Date('2026-12-11T10:00:00Z'),
		toFake: ['Date'],
	});
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

test('init gives the first admin its address, primary and unverified', async () => {
	const mockKnex = knex.default({ client: MockClient });
	const dbTracker = createTracker(mockKnex);
	dbTracker.on.insert(/.*/).response([]);
	vi.mocked(createDBConnection).mockReturnValue(mockKnex);

	vi.mocked(inquirer.prompt)
		.mockResolvedValueOnce({ client: 'PostgreSQL / Redshift' })
		.mockResolvedValueOnce({ database: 'directus' })
		.mockResolvedValueOnce({
			email: ' ada@example.com ',
			password: 'pass-1',
		});

	vi.spyOn(process.stdout, 'write').mockReturnValue(true);
	const exitSpy = vi.spyOn(process, 'exit').mockReturnValue(undefined as never);

	await initProject();

	const addressInsert = dbTracker.history.insert.at(-1)!;

	expect(addressInsert.sql).toBe(
		'insert into "directus_user_emails" '
		+ '("address", "date_created", "id", "primary", "user", "verified") '
		+ 'values (?, ?, ?, ?, ?, ?)',
	);

	expect(addressInsert.bindings).toStrictEqual([
		'ada@example.com',
		new Date('2026-12-11T10:00:00Z'),
		expect.any(String),
		true,
		expect.any(String),
		false,
	]);

	expect(exitSpy).toHaveBeenCalledExactlyOnceWith(0);
});
