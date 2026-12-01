import { SchemaBuilder } from '@directus/schema-builder';
import knex from 'knex';
import { MockClient, createTracker } from 'knex-mock-client';
import { expect, test, vi } from 'vitest';

vi.mock('../../src/database/index', () => ({
	default: vi.fn(),
	getDatabaseClient: vi.fn().mockReturnValue('postgres'),
}));

vi.mock('../utils/get-schema.js', () => ({ getSchema: vi.fn() }));

vi.mock('../utils/get-auth-providers.js', () => ({
	getAuthProviders: vi.fn(() => []),
}));

const { FieldsService } = await import('./fields.js');
const { getAuthProviders } = await import('../utils/get-auth-providers.js');

class Client_PG extends MockClient {}

// Rule 60 A: a provider whose protocol only its AUTH_<P>_PRESET sets is
// registered after this module loads
test('readOne lists a provider registered after the module loads in kind', async () => {
	const db = knex.default({ client: Client_PG });
	const tracker = createTracker(db);

	tracker.on.select('directus_fields').response(undefined);

	vi.mocked(getAuthProviders).mockReturnValue([
		{ name: 'google', protocol: 'openid' },
	]);

	vi.spyOn(FieldsService.prototype, 'columnInfo')
		.mockRejectedValue(new Error('no column'));

	const service = new FieldsService({
		knex: db,
		schema: new SchemaBuilder().build(),
	});

	expect(await service.readOne('directus_user_identities', 'kind'))
		.toMatchObject({
			meta: {
				options: {
					choices: [
						{ text: '$t:email', value: 'email' },
						{ text: 'Google', value: 'google' },
					],
				},
			},
		});
});
