import { ForbiddenError } from '@directus/errors';
import type {
	AbstractServiceOptions,
	Item,
	ItemPermissions,
	MutationOptions,
	Permission,
	PrimaryKey,
	Query,
	QueryOptions,
	UpdateGroup,
	WithMeta,
} from '@directus/types';
import { clearCachesAfterCommit } from '../utils/clear-caches-after-commit.js';
import { fetchPermissions } from '../permissions/lib/fetch-permissions.js';
import { fetchPolicies } from '../permissions/lib/fetch-policies.js';
import { withAppMinimalPermissions } from '../permissions/lib/with-app-minimal-permissions.js';
import type { ValidateAccessOptions } from '../permissions/modules/validate-access/validate-access.js';
import { validateAccess } from '../permissions/modules/validate-access/validate-access.js';
import { uniq } from '../utils/lodash-es-used.js';
import { withMeta, withoutMeta } from '../utils/read-meta.js';
import {
	refuseUnsavableFilter,
	refuseUnsavablePreset,
} from '../utils/parse-filter.js';
import { ItemsService } from './items.js';
import type { Syntax2Query } from './query-syntax-version.js';

export class PermissionsService extends ItemsService {
	constructor(options: AbstractServiceOptions) {
		super('directus_permissions', options);
	}

	private async clearCaches(opts?: MutationOptions) {
		await clearCachesAfterCommit(this.knex, this.cache, opts);
	}

	override async readByQuery(
		query: Query | Syntax2Query,
		opts?: QueryOptions,
	): Promise<WithMeta<Partial<Item>[]>> {
		// The app minimal permissions are filtered by the same filter as the rows.
		const syntax1Query = await this.syntax1QueryOfCall(query, opts);

		const result = await super.readByQuery(
			syntax1Query,
			{ ...opts, querySyntaxVersion: 1 },
		);

		// withAppMinimalPermissions returns a fresh array, so carry the read's scoped
		// cache fingerprint rider across.
		return withMeta(
			withAppMinimalPermissions(
				this.accountability,
				withoutMeta(result) as Permission[],
				syntax1Query.filter,
			) as Partial<Item>[],
			result.getMeta(),
		);
	}

	override async createMany(data: Partial<Item>[], opts?: MutationOptions) {
		refuseUnsavablePermissions(data);

		const res = await super.createMany(data, opts);

		await this.clearCaches(opts);

		return res;
	}

	override async updateGroups(groups: UpdateGroup<Item>[], opts?: MutationOptions) {
		refuseUnsavablePermissions(groups.map((group) => {
			return group.data;
		}));

		const res = await super.updateGroups(groups, opts);

		await this.clearCaches(opts);

		return res;
	}

	override async upsertMany(payloads: Partial<Item>[], opts?: MutationOptions) {
		refuseUnsavablePermissions(payloads);

		const res = await super.upsertMany(payloads, opts);

		await this.clearCaches(opts);

		return res;
	}

	override async deleteMany(keys: PrimaryKey[], opts?: MutationOptions) {
		const res = await super.deleteMany(keys, opts);

		await this.clearCaches(opts);

		return res;
	}

	async getItemPermissions(collection: string, primaryKey?: string): Promise<ItemPermissions> {
		if (!this.accountability?.user) {
			throw new ForbiddenError({ reason: 'You must be authenticated to read item permissions.' });
		}

		if (this.accountability?.admin) {
			return {
				update: { access: true },
				delete: { access: true },
				share: { access: true },
			};
		}

		const itemPermissions: ItemPermissions = {
			update: { access: false },
			delete: { access: false },
			share: { access: false },
		};

		let updateAction: 'update' | 'create' = 'update';

		const schema = this.schema.collections[collection];

		if (schema?.singleton) {
			const itemsService = new ItemsService(collection, {
				knex: this.knex,
				schema: this.schema,
			});

			const query: Query = {
				fields: [schema.primary],
				limit: 1,
			};

			try {
				const result = await itemsService.readByQuery(query);

				if (!result[0]) {
					updateAction = 'create';
				}
			}
			catch {
				updateAction = 'create';
			}
		}

		await Promise.all(
			Object.keys(itemPermissions).map((key) => {
				const action = key as keyof ItemPermissions;

				const checkAction = action === 'update'
					? updateAction
					: action;

				if (!this.accountability) {
					itemPermissions[action].access = true;
					return Promise.resolve();
				}

				const opts: ValidateAccessOptions = {
					accountability: this.accountability,
					action: checkAction,
					collection,
				};

				if (primaryKey) {
					opts.primaryKeys = [primaryKey];
				}

				return validateAccess(opts, {
					schema: this.schema,
					knex: this.knex,
				})
					.then(() => (itemPermissions[action].access = true))
					.catch(() => {});
			}),
		);

		if (schema?.singleton && itemPermissions.update.access) {
			const context = { schema: this.schema, knex: this.knex };
			const policies = await fetchPolicies(this.accountability, context);

			const permissions = await fetchPermissions(
				{ policies, accountability: this.accountability, action: updateAction, collections: [collection] },
				context,
			);

			let fields: string[] = [];
			let presets = {};

			for (const permission of permissions) {
				if (permission.fields && fields[0] !== '*') {
					fields = uniq([...fields, ...permission.fields]);

					if (fields.includes('*')) {
						fields = ['*'];
					}
				}

				if (permission.presets) {
					presets = { ...(presets ?? {}), ...permission.presets };
				}
			}

			itemPermissions.update.fields = fields;
			itemPermissions.update.presets = presets;
		}

		return itemPermissions;
	}
}

function refuseUnsavablePermissions(permissionPayloads: Partial<Item>[]) {
	for (const permissionPayload of permissionPayloads) {
		refuseUnsavableFilter(permissionPayload['permissions']);
		refuseUnsavableFilter(permissionPayload['validation']);
		refuseUnsavablePreset(permissionPayload['presets']);
	}
}
