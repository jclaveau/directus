import { ForbiddenError } from '@directus/errors';
import { SchemaBuilder } from '@directus/schema-builder';
import knex, { type Knex } from 'knex';
import { MockClient } from 'knex-mock-client';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { AuthEventsService } from '../services/auth-events.js';
import { UserEmailsService } from '../services/user-emails.js';
import { UserIdentitiesService } from '../services/user-identities.js';
import { getService } from './get-service.js';

vi.mock('../database/index.js', () => ({
	default: vi.fn(),
	getDatabaseClient: vi.fn().mockReturnValue('postgres'),
}));

const schema = new SchemaBuilder().build();

let db: Knex;

beforeAll(() => {
	db = knex.default({ client: MockClient });
});

describe('Utils / getService', () => {
	it('should throw ForbiddenError for an unhandled directus_* collection', () => {
		expect(() => getService('directus_unknown', { knex: db, schema })).toThrowError(ForbiddenError);

		expect(() => getService('directus_unknown', { knex: db, schema })).toThrowError(
			'Forbidden access to directus_* collections',
		);
	});

	it('serves the identities through their rules (point 2 A)', () => {
		const service = getService('directus_user_identities', { knex: db, schema });

		expect(service).toBeInstanceOf(UserIdentitiesService);
		expect(service.collection).toBe('directus_user_identities');
	});

	it('serves the addresses through their rules', () => {
		const service = getService('directus_user_emails', { knex: db, schema });

		expect(service).toBeInstanceOf(UserEmailsService);
		expect(service.collection).toBe('directus_user_emails');
	});

	it('serves the auth events through their rules', () => {
		const service = getService('directus_auth_events', { knex: db, schema });

		expect(service).toBeInstanceOf(AuthEventsService);
		expect(service.collection).toBe('directus_auth_events');
	});
});
