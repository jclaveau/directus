import { ForbiddenError } from '@directus/errors';
import { SchemaBuilder } from '@directus/schema-builder';
import knex from 'knex';
import { MockClient, createTracker } from 'knex-mock-client';
import { afterEach, expect, onTestFinished, test, vi } from 'vitest';
import { ItemsService, UserIdentitiesService } from './index.js';

vi.mock('../../src/database/index', () => {
	return {
		default: vi.fn(),
		getDatabaseForAccountability: vi.fn(),
		getDatabaseClient: vi.fn().mockReturnValue('postgres'),
	};
});

vi.mock('@directus/env', () => {
	return {
		useEnv: vi.fn().mockReturnValue({
			AUTH_PROVIDERS: [],
			EMAIL_TEMPLATES_PATH: './templates',
		}),
	};
});

const schema = new SchemaBuilder()
	.collection('directus_users', (c) => {
		c.field('id').uuid()
			.primary();
	})
	.collection('directus_user_identities', (c) => {
		c.field('id').uuid()
			.primary();

		c.field('user').uuid();
		c.field('kind').string();
	})
	.build();

// Its own file: knex locks rows only on a dialect, and a pg mock client
// turns every mock client of the file to pg
const pgDatabase = knex.default({ client: MockClient, dialect: 'pg' });
const tracker = createTracker(pgDatabase);
const service = new UserIdentitiesService({ knex: pgDatabase, schema });

afterEach(() => {
	tracker.reset();
});

test('refuses an identity of another account', async () => {
	tracker.on.select('directus_user_identities').response(undefined);

	await expect(service.removeAccountIdentity(
		'user-id-1',
		'1c7d3f52-6a08-4b9e-8f21-5d3e9a7c4b60',
	))
		.rejects.toStrictEqual(new ForbiddenError({
			reason: 'The identity "1c7d3f52-6a08-4b9e-8f21-5d3e9a7c4b60"'
				+ ' isn\'t one of the account\'s',
		}));

	expect(tracker.history.select).toMatchObject([{
		sql: 'select "id", "kind" from "directus_user_identities"'
			+ ' where "id" = $1 and "user" = $2 limit $3',
		bindings: ['1c7d3f52-6a08-4b9e-8f21-5d3e9a7c4b60', 'user-id-1', 1],
	}]);
});

test('refuses an id that is no uuid without reading it', async () => {
	await expect(service.removeAccountIdentity('user-id-1', 'foo'))
		.rejects.toStrictEqual(new ForbiddenError({
			reason: 'The identity "foo" isn\'t one of the account\'s',
		}));

	expect(tracker.history.select).toStrictEqual([]);
});

test('hands deleteMany the last identity to refuse (rule 14 A)', async () => {
	tracker.on.select('directus_user_identities').response(
		{ id: '6a0e2b1c-3d4f-4e5a-8b9c-0d1e2f3a4b5c' },
	);

	const superDeleteMany = vi.spyOn(ItemsService.prototype, 'deleteMany')
		.mockResolvedValue(['6a0e2b1c-3d4f-4e5a-8b9c-0d1e2f3a4b5c']);

	onTestFinished(() => {
		superDeleteMany.mockRestore();
	});

	await service.removeAccountIdentity(
		'user-id-1',
		'6a0e2b1c-3d4f-4e5a-8b9c-0d1e2f3a4b5c',
	);

	// Its validateKeysToDelete refuses the last one, in the delete's transaction
	expect(superDeleteMany.mock.calls).toStrictEqual([
		[
			['6a0e2b1c-3d4f-4e5a-8b9c-0d1e2f3a4b5c'],
			{ bypassEmitAction: expect.any(Function) },
		],
	]);

	// No accountability: the owner's own delete writes no revision
	expect(superDeleteMany.mock.contexts[0]).toMatchObject({ accountability: null });
});
