import { ForbiddenError, InvalidPayloadError } from '@directus/errors';
import { SchemaBuilder } from '@directus/schema-builder';
import knex from 'knex';
import { MockClient, createTracker } from 'knex-mock-client';
import { afterEach, expect, onTestFinished, test, vi } from 'vitest';
import { ItemsService, UsersService } from './index.js';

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
		c.field('verified').boolean();
	})
	.build();

// Its own file: knex locks rows only on a dialect, and a pg mock client
// turns every mock client of the file to pg
const pgDatabase = knex.default({ client: MockClient, dialect: 'pg' });
const tracker = createTracker(pgDatabase);
const service = new UsersService({ knex: pgDatabase, schema });

afterEach(() => {
	tracker.reset();
});

test('refuses an identity of another account', async () => {
	tracker.on.select('directus_user_identities').response([
		{
			id: 'identity-email',
			kind: 'email',
			verified: true,
		},
	]);

	await expect(service.removeIdentity('user-id-1', 'identity-other'))
		.rejects.toEqual(new ForbiddenError({
			reason: `The identity "identity-other" isn't one of the account's`,
		}));
});

test('hands deleteMany the last identity\'s refusal (point 2 A)', async () => {
	tracker.on.select('select distinct "user"').response([]);

	tracker.on.select('directus_user_identities').response([
		{
			id: '6a0e2b1c-3d4f-4e5a-8b9c-0d1e2f3a4b5c',
			user: 'user-id-1',
		},
	]);

	const deleteMany = vi.spyOn(ItemsService.prototype, 'deleteMany')
		.mockResolvedValue(['6a0e2b1c-3d4f-4e5a-8b9c-0d1e2f3a4b5c']);

	onTestFinished(() => {
		deleteMany.mockRestore();
	});

	await service.removeIdentity(
		'user-id-1',
		'6a0e2b1c-3d4f-4e5a-8b9c-0d1e2f3a4b5c',
	);

	// As ItemsService.deleteMany throws a stored refusal
	expect(deleteMany).toHaveBeenCalledWith(
		['6a0e2b1c-3d4f-4e5a-8b9c-0d1e2f3a4b5c'],
		{
			preMutationError: new InvalidPayloadError({
				reason: 'The identity "6a0e2b1c-3d4f-4e5a-8b9c-0d1e2f3a4b5c" is the'
					+ ' account\'s last identity',
			}),
		},
	);
});

test('deletes an identity the account holds others of', async () => {
	tracker.on.select('directus_user_identities').response([
		{ id: 'identity-github' },
		{ id: 'identity-removed' },
	]);

	const deleteOne = vi.spyOn(ItemsService.prototype, 'deleteOne')
		.mockResolvedValue('identity-removed');

	onTestFinished(() => {
		deleteOne.mockRestore();
	});

	await service.removeIdentity('user-id-1', 'identity-removed');

	expect(deleteOne).toHaveBeenCalledWith('identity-removed');
	expect(tracker.history.update).toStrictEqual([]);
});
