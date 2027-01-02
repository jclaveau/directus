import { Action } from '@directus/constants';
import { withoutMeta } from '../utils/read-meta.js';
import { ForbiddenError, InvalidPayloadError, UnprocessableContentError } from '@directus/errors';
import type {
	AbstractServiceOptions,
	ContentVersion,
	Filter,
	Item,
	MutationOptions,
	PrimaryKey,
	Query,
	UpdateGroup,
} from '@directus/types';
import Joi from 'joi';
import objectHash from 'object-hash';
import { getCache } from '../cache.js';
import emitter from '../emitter.js';
import { purgeScopedCache } from '../scoped-cache/index.js';
import { validateAccess } from '../permissions/modules/validate-access/validate-access.js';
import { assign, pick } from '../utils/lodash-es-used.js';
import { markParsedFilter } from '../utils/parse-filter.js';
import { shouldClearCache } from '../utils/should-clear-cache.js';
import { ActivityService } from './activity.js';
import { ItemsService } from './items.js';
import { PayloadService } from './payload.js';
import { RevisionsService } from './revisions.js';

export class VersionsService extends ItemsService {
	constructor(options: AbstractServiceOptions) {
		super('directus_versions', options);
	}

	private async validateCreateData(data: Partial<Item>): Promise<void> {
		const versionCreateSchema = Joi.object({
			key: Joi.string().required(),
			name: Joi.string().allow(null),
			collection: Joi.string().required(),
			item: Joi.string().required(),
		});

		const { error } = versionCreateSchema.validate(data);
		if (error) throw new InvalidPayloadError({ reason: error.message });

		// Reserves the "main" version key for the version query parameter
		if (data['key'] === 'main') throw new InvalidPayloadError({ reason: `"main" is a reserved version key` });

		if (this.accountability) {
			try {
				await validateAccess(
					{
						accountability: this.accountability,
						action: 'read',
						collection: data['collection'],
						primaryKeys: [data['item']],
					},
					{
						schema: this.schema,
						knex: this.knex,
					},
				);
			} catch {
				throw new ForbiddenError();
			}
		}

		const { CollectionsService } = await import('./collections.js');

		const collectionsService = new CollectionsService({
			knex: this.knex,
			schema: this.schema,
		});

		const existingCollection = await collectionsService.readOne(data['collection']);

		if (!existingCollection.meta?.versioning) {
			throw new UnprocessableContentError({
				reason: `Content Versioning is not enabled for collection "${data['collection']}"`,
			});
		}

		const sudoService = new VersionsService({
			knex: this.knex,
			schema: this.schema,
		});

		// A version key is data: a key `$NOW` is compared as the text.
		const existingVersions = await sudoService.readByQuery({
			aggregate: { count: ['*'] },
			filter: markParsedFilter({
				key: { _eq: data['key'] },
				collection: { _eq: data['collection'] },
				item: { _eq: data['item'] },
			}),
		});

		if (existingVersions[0]!['count'] > 0) {
			throw new UnprocessableContentError({
				reason: `Version "${data['key']}" already exists for item "${data['item']}" in collection "${data['collection']}"`,
			});
		}
	}

	async getMainItem(collection: string, item: PrimaryKey, query?: Query): Promise<Item> {
		const itemsService = new ItemsService(collection, {
			knex: this.knex,
			accountability: this.accountability,
			schema: this.schema,
		});

		return await itemsService.readOne(item, query);
	}

	async verifyHash(
		collection: string,
		item: PrimaryKey,
		hash: string,
	): Promise<{ outdated: boolean; mainHash: string }> {
		const mainItem = await this.getMainItem(collection, item);

		const mainHash = objectHash(mainItem);

		return { outdated: hash !== mainHash, mainHash };
	}

	async getVersionSaves(key: string, collection: string, item: string | undefined): Promise<Partial<Item>[] | null> {
		const filter: Filter = {
			key: { _eq: key },
			collection: { _eq: collection },
		};

		if (item) {
			filter['item'] = { _eq: item };
		}

		// A version key is data: a key `$NOW` is compared as the text.
		const versions = await this.readByQuery(
			{ filter: markParsedFilter(filter) },
			{ querySyntaxVersion: 1 },
		);

		if (!versions?.[0]) return null;

		if (versions[0]['delta']) {
			return [versions[0]['delta']];
		}

		return null;
	}

	override async createMany(data: Partial<Item>[], opts?: MutationOptions): Promise<PrimaryKey[]> {
		if (!Array.isArray(data)) {
			throw new InvalidPayloadError({ reason: 'Input should be an array of items' });
		}

		const keyCombos = new Set();

		for (const item of data) {
			const keyCombo = JSON.stringify([
				item['key'],
				item['collection'],
				String(item['item']),
			]);

			if (keyCombos.has(keyCombo)) {
				throw new UnprocessableContentError({
					reason: `Cannot create multiple versions on "${item['item']}" in collection "${item['collection']}" with the same key "${item['key']}"`,
				});
			}

			keyCombos.add(keyCombo);
		}

		for (const versionRow of data) {
			await this.validateCreateData(versionRow);

			const mainItem = await this.getMainItem(
				versionRow['collection'],
				versionRow['item'],
			);

			versionRow['hash'] = objectHash(mainItem);
		}

		return super.createMany(data, opts);
	}

	override async updateGroups(
		groups: UpdateGroup<Item>[],
		opts?: MutationOptions,
	): Promise<PrimaryKey[]> {
		// Only allow updates on "key" and "name" fields
		const versionUpdateSchema = Joi.object({
			key: Joi.string(),
			name: Joi.string().allow(null),
		});

		const keyCombos = new Set();

		// A version the batch renames frees its old key; keyCombos still refuses
		// two rows claiming one.
		const renamedKeys = groups
			.filter(({ data }) => {
				return 'key' in data;
			})
			.flatMap(({ keys }) => {
				return keys;
			});

		for (const { data, keys } of groups) {
			const { error } = versionUpdateSchema.validate(data);

			if (error) {
				throw new InvalidPayloadError({ reason: error.message });
			}

			if (!('key' in data)) {
				continue;
			}

			// Reserves the "main" version key for the version query parameter
			if (data['key'] === 'main') throw new InvalidPayloadError({ reason: `"main" is a reserved version key` });

			for (const pk of keys) {
				const { collection, item } = await this.readOne(
					pk,
					{ fields: ['collection', 'item'] },
					{ querySyntaxVersion: 1 },
				);

				const keyCombo = JSON.stringify([data['key'], collection, String(item)]);

				if (keyCombos.has(keyCombo)) {
					throw new UnprocessableContentError({
						reason: `Cannot update multiple versions on "${item}" in collection "${collection}" to the same key "${data['key']}"`,
					});
				}

				keyCombos.add(keyCombo);

				// A version key is data: a key `$NOW` is compared as the text.
				const existingVersions = await super.readByQuery({
					aggregate: { count: ['*'] },
					filter: markParsedFilter({
						id: { _nin: renamedKeys },
						key: { _eq: data['key'] },
						collection: { _eq: collection },
						item: { _eq: item },
					}),
				}, { querySyntaxVersion: 1 });

				if (existingVersions[0]!['count'] > 0) {
					throw new UnprocessableContentError({
						reason: `Version "${data['key']}" already exists for item "${item}" in collection "${collection}"`,
					});
				}
			}
		}

		return super.updateGroups(groups, opts);
	}

	async save(key: PrimaryKey, data: Partial<Item>): Promise<Partial<Item>> {
		const version = await super.readOne(key, {}, { querySyntaxVersion: 1 });

		const payloadService = new PayloadService(this.collection, {
			accountability: this.accountability,
			knex: this.knex,
			schema: this.schema,
		});

		const activityService = new ActivityService({
			knex: this.knex,
			schema: this.schema,
		});

		const revisionsService = new RevisionsService({
			knex: this.knex,
			schema: this.schema,
		});

		const { item, collection } = version;

		const activity = await activityService.createOne({
			action: Action.VERSION_SAVE,
			user: this.accountability?.user ?? null,
			collection,
			ip: this.accountability?.ip ?? null,
			user_agent: this.accountability?.userAgent ?? null,
			origin: this.accountability?.origin ?? null,
			item,
		});

		const revisionDelta = await payloadService.prepareDelta(data);

		await revisionsService.createOne({
			activity,
			version: key,
			collection,
			item,
			data: revisionDelta,
			delta: revisionDelta,
		});

		const finalVersionDelta = assign({}, version['delta'], revisionDelta ? JSON.parse(revisionDelta) : null);

		const sudoService = new ItemsService(this.collection, {
			knex: this.knex,
			schema: this.schema,
		});

		await sudoService.updateOne(key, { delta: finalVersionDelta });

		const { cache } = getCache();

		if (shouldClearCache(cache, undefined, collection)) {
			// A version save changes content reads of `collection` merged via `?version=`,
			// but an arbitrary delta pins no value slice → collection-wide purge (null)
			// rather than flushing every other collection's cache.
			await purgeScopedCache(cache, collection, null);
		}

		return finalVersionDelta;
	}

	async promote(version: PrimaryKey, mainHash: string, fields?: string[]) {
		const { collection, item, delta } = withoutMeta(
			await this.readOne(version, {}, { querySyntaxVersion: 1 }),
		) as ContentVersion;

		// will throw an error if the accountability does not have permission to update the item
		if (this.accountability) {
			await validateAccess(
				{
					accountability: this.accountability,
					action: 'update',
					collection,
					primaryKeys: [item],
				},
				{
					schema: this.schema,
					knex: this.knex,
				},
			);
		}

		if (!delta) {
			throw new UnprocessableContentError({
				reason: `No changes to promote`,
			});
		}

		const { outdated } = await this.verifyHash(collection, item, mainHash);

		if (outdated) {
			throw new UnprocessableContentError({
				reason: `Main item has changed since this version was last updated`,
			});
		}

		const payloadToUpdate = fields ? pick(delta, fields) : delta;

		const itemsService = new ItemsService(collection, {
			accountability: this.accountability,
			knex: this.knex,
			schema: this.schema,
		});

		const payloadAfterHooks = await emitter.emitFilter(
			['items.promote', `${collection}.items.promote`],
			payloadToUpdate,
			{
				collection,
				item,
				version,
			},
			{
				database: this.knex,
				schema: this.schema,
				accountability: this.accountability,
			},
		);

		const updatedItemKey = await itemsService.updateOne(item, payloadAfterHooks);

		emitter.emitAction(
			['items.promote', `${collection}.items.promote`],
			{
				payload: payloadAfterHooks,
				collection,
				item: updatedItemKey,
				version,
			},
			{
				database: this.knex,
				schema: this.schema,
				accountability: this.accountability,
			},
		);

		return updatedItemKey;
	}
}
