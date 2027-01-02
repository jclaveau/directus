import { oneLine } from '@directus/utils';
import { ForbiddenError } from '@directus/errors';
import { SchemaBuilder } from '@directus/schema-builder';
import type { Accountability } from '@directus/types';
import knex, { type Knex } from 'knex';
import { MockClient, createTracker, type Tracker } from 'knex-mock-client';
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from 'vitest';

const env: Record<string, any> = {
	CACHE_AUTO_PURGE: true,
	CACHE_NAMESPACE: 'scalabus',
	MAX_BATCH_MUTATION: 100000,
};

vi.mock('@directus/env', () => {
	return { useEnv: () => env };
});

vi.mock('../../src/database/index', () => {
	return {
		default: vi.fn(),
		getDatabaseClient: vi.fn().mockReturnValue('postgres'),
	};
});

vi.mock('../cache.js', () => {
	return {
		getCache: () => {
			return { cache: null, systemCache: null, localSchemaCache: null, lockCache: null };
		},
		clearSystemCache: vi.fn(),
	};
});

// validateAccess is the per-action gate; the suite drives access by resolving (grant)
// or rejecting (deny) so the update/delete/share flags are deterministic.
const validateAccess = vi.fn();

vi.mock('../permissions/modules/validate-access/validate-access.js', () => {
	return {
		validateAccess: (...args: unknown[]) => validateAccess(...args),
	};
});

// The singleton update-fields enrichment (post-line-172) hits these; stub them so the
// branch runs without a real policy/permission DB chain.
vi.mock('../permissions/lib/fetch-policies.js', () => {
	return { fetchPolicies: vi.fn().mockResolvedValue([]) };
});

vi.mock('../permissions/lib/fetch-permissions.js', () => {
	return { fetchPermissions: vi.fn().mockResolvedValue([]) };
});

const { PermissionsService } = await import('./permissions.js');
const { ItemsService } = await import('./items.js');
const { clearSystemCache } = await import('../cache.js');
const { transaction } = await import('../utils/transaction.js');
const { withMeta } = await import('../utils/read-meta.js');

const plainSchema = new SchemaBuilder()
	.collection('articles', (c) => {
		c.field('id').id();
		c.field('title').string();
	})
	.build();

const singletonSchema = new SchemaBuilder()
	.collection('settings', (c) => {
		c.field('id').id();
		c.field('title').string();
	})
	.build();

singletonSchema.collections['settings']!.singleton = true;

const nonAdmin: Accountability = {
	user: 'u',
	role: null,
	roles: [],
	admin: false,
	app: true,
	ip: null,
};

// Extract the `action` each validateAccess call was made with, sorted for stable assertion.
function actionsFromCalls(): string[] {
	return validateAccess.mock.calls
		.map(([opts]) => (opts as { action: string }).action)
		.sort();
}

describe('PermissionsService.getItemPermissions', () => {
	let db: Knex;
	let tracker: Tracker;

	beforeAll(() => {
		db = knex.default({ client: MockClient });
		tracker = createTracker(db);
	});

	beforeEach(() => {
		validateAccess.mockReset();
	});

	afterEach(() => {
		tracker.reset();
	});

	function service(accountability: Accountability | null, schema = plainSchema) {
		return new PermissionsService({ knex: db, schema, accountability });
	}

	// Lines 96/98: unauthenticated callers are rejected before any permission lookup.
	it('throws ForbiddenError when accountability is null', async () => {
		await expect(service(null).getItemPermissions('articles')).rejects.toBeInstanceOf(
			ForbiddenError,
		);
	});

	it('throws ForbiddenError when accountability has no user', async () => {
		const noUser = { ...nonAdmin, user: null } as Accountability;

		await expect(service(noUser).getItemPermissions('articles')).rejects.toBeInstanceOf(
			ForbiddenError,
		);
	});

	// Admin short-circuit returns blanket access without touching validateAccess.
	it('returns blanket access for admins', async () => {
		const admin = { ...nonAdmin, admin: true } as Accountability;
		const result = await service(admin).getItemPermissions('articles');

		expect(result).toEqual({
			update: { access: true },
			delete: { access: true },
			share: { access: true },
		});

		expect(validateAccess).not.toHaveBeenCalled();
	});

	// Lines 145-147 (checkAction ternary): a non-singleton collection keeps updateAction
	// = 'update', so the update branch passes 'update' through, not 'create'.
	it(oneLine`
		checks the update action with checkAction="update" for a non-singleton collection
	`, async () => {
		validateAccess.mockResolvedValue(undefined);

		await service(nonAdmin).getItemPermissions('articles');

		expect(actionsFromCalls()).toEqual(['delete', 'share', 'update']);
	});

	// Lines 132-136: singleton WITH a row keeps updateAction = 'update'.
	it('keeps updateAction="update" when the singleton already has a row', async () => {
		validateAccess.mockResolvedValue(undefined);
		tracker.on.select('settings').response([{ id: 1 }]);

		await service(nonAdmin, singletonSchema).getItemPermissions('settings');

		expect(actionsFromCalls()).toEqual(['delete', 'share', 'update']);
	});

	// Lines 132-135 (the !result[0] branch): an empty singleton flips updateAction to
	// 'create', which the ternary then forwards as checkAction for the update key.
	it('flips updateAction to "create" when the singleton has no row', async () => {
		validateAccess.mockResolvedValue(undefined);
		tracker.on.select('settings').response([]);

		await service(nonAdmin, singletonSchema).getItemPermissions('settings');

		// 'update' became 'create'; 'delete'/'share' pass through unchanged.
		expect(actionsFromCalls()).toEqual(['create', 'delete', 'share']);
	});

	// Lines 136-138 (catch): a failing singleton read also flips updateAction to 'create'.
	it('flips updateAction to "create" when the singleton read throws', async () => {
		validateAccess.mockResolvedValue(undefined);
		tracker.on.select('settings').simulateError('boom');

		await service(nonAdmin, singletonSchema).getItemPermissions('settings');

		expect(actionsFromCalls()).toEqual(['create', 'delete', 'share']);
	});

	// A denied action leaves its access flag false; a granted one flips it true.
	it('reflects per-action grant/deny from validateAccess', async () => {
		validateAccess.mockImplementation(async (opts: { action: string }) => {
			if (opts.action === 'delete') {
				throw new ForbiddenError({ reason: 'no' });
			}
		});

		const result = await service(nonAdmin).getItemPermissions('articles');

		expect(result.update.access).toBe(true);
		expect(result.delete.access).toBe(false);
		expect(result.share.access).toBe(true);
	});
});

describe('PermissionsService updates', () => {
	const permissionsSchema = new SchemaBuilder()
		.collection('directus_permissions', (c) => {
			c.field('id').id();
		})
		.build();

	afterEach(() => {
		vi.restoreAllMocks();
		vi.mocked(clearSystemCache).mockClear();
	});

	it('clears the system cache once per batch', async () => {
		vi.spyOn(ItemsService.prototype, 'updateGroups').mockResolvedValue([1, 2]);

		await new PermissionsService({
			knex: knex.default({ client: MockClient }),
			schema: permissionsSchema,
		}).updateBatch([
			{ id: 1, action: 'read' },
			{ id: 2, action: 'update' },
		]);

		expect(clearSystemCache).toHaveBeenCalledTimes(1);
	});

	it('clears the system cache once the parent transaction commits', async () => {
		vi.spyOn(ItemsService.prototype, 'createMany').mockResolvedValue([3]);

		const database = knex.default({ client: MockClient });
		const databaseTracker = createTracker(database);
		const transactionStates: string[][] = [];

		vi.mocked(clearSystemCache).mockImplementationOnce(async () => {
			transactionStates.push(
				databaseTracker.history.transactions.map((trx) => trx.state),
			);
		});

		await transaction(database, async (trx) => {
			await new PermissionsService({ knex: trx, schema: permissionsSchema })
				.createOne({ action: 'read' });
		});

		expect(transactionStates).toEqual([['committed']]);
	});

	it('clears the system cache once per single-row update', async () => {
		vi.spyOn(ItemsService.prototype, 'updateGroups').mockResolvedValue([1]);

		await new PermissionsService({
			knex: knex.default({ client: MockClient }),
			schema: permissionsSchema,
		}).updateOne(1, { action: 'read' });

		expect(clearSystemCache).toHaveBeenCalledTimes(1);
	});
});

describe('PermissionsService refuses an unreadable $NOW on save', () => {
	const permissionsSchema = new SchemaBuilder()
		.collection('directus_permissions', (c) => {
			c.field('id').id();
		})
		.build();

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it.each([
		['permissions', { due_on: { _gte: '$NOW(-1 dya)' } }],
		['validation', { due_on: { _gte: '$NOW(-1 dya)' } }],
		['presets', { due_on: '$NOW(-1 dya)' }],
	])('refuses a created %s holding one', async (column, storedValue) => {
		const createMany = vi.spyOn(ItemsService.prototype, 'createMany')
			.mockResolvedValue([1]);

		await expect(new PermissionsService({
			knex: knex.default({ client: MockClient }),
			schema: permissionsSchema,
		}).createOne({
			collection: 'articles',
			action: 'read',
			[column]: storedValue,
		})).rejects.toThrowError(expect.objectContaining({
			code: 'INVALID_PAYLOAD',
			message: 'Invalid payload. "$NOW(-1 dya)" holds no date adjustment.',
		}));

		expect(createMany).not.toHaveBeenCalled();
	});

	it('refuses an updated permission holding one', async () => {
		const updateGroups = vi.spyOn(ItemsService.prototype, 'updateGroups')
			.mockResolvedValue([1]);

		await expect(new PermissionsService({
			knex: knex.default({ client: MockClient }),
			schema: permissionsSchema,
		}).updateOne(1, {
			permissions: { due_on: { _gte: '$NOW(-1 dya)' } },
		})).rejects.toThrowError(expect.objectContaining({
			code: 'INVALID_PAYLOAD',
			message: 'Invalid payload. "$NOW(-1 dya)" holds no date adjustment.',
		}));

		expect(updateGroups).not.toHaveBeenCalled();
	});

	it('refuses an upserted permission holding one', async () => {
		const upsertMany = vi.spyOn(ItemsService.prototype, 'upsertMany')
			.mockResolvedValue([1]);

		await expect(new PermissionsService({
			knex: knex.default({ client: MockClient }),
			schema: permissionsSchema,
		}).upsertMany([{
			id: 1,
			validation: { due_on: { _gte: '$NOW(-1 dya)' } },
		}])).rejects.toThrowError(expect.objectContaining({
			code: 'INVALID_PAYLOAD',
			message: 'Invalid payload. "$NOW(-1 dya)" holds no date adjustment.',
		}));

		expect(upsertMany).not.toHaveBeenCalled();
	});
});

describe('PermissionsService reads a syntax 2 query', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('adds the app minimal permissions its converted filter reads', async () => {
		const itemsReadByQuery = vi.spyOn(ItemsService.prototype, 'readByQuery')
			.mockResolvedValue(withMeta([], { scopedCacheFingerprints: [] }));

		await expect(new PermissionsService({
			knex: knex.default({ client: MockClient }),
			schema: plainSchema,
			accountability: nonAdmin,
			querySyntaxVersion: 2,
		}).readByQuery({
			filter: {
				collection: { _in: 'directus_settings,directus_translations' },
			},
		})).resolves.toEqual([
			{
				policy: null,
				permissions: {},
				validation: null,
				presets: null,
				fields: ['*'],
				system: true,
				collection: 'directus_translations',
				action: 'read',
			},
			{
				policy: null,
				permissions: {},
				validation: null,
				presets: null,
				fields: ['*'],
				system: true,
				collection: 'directus_settings',
				action: 'read',
			},
			{
				policy: null,
				permissions: {},
				validation: null,
				presets: null,
				fields: ['*'],
				system: true,
				collection: 'directus_translations',
				action: 'read',
			},
		]);

		expect(itemsReadByQuery).toHaveBeenCalledExactlyOnceWith(
			{
				fields: ['*'],
				filter: {
					collection: { _in: ['directus_settings', 'directus_translations'] },
				},
			},
			{ querySyntaxVersion: 1 },
		);
	});
});
