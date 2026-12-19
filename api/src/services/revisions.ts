import { InvalidPayloadError } from '@directus/errors';
import type {
	AbstractServiceOptions,
	Item,
	MutationOptions,
	PrimaryKey,
	UpdateGroup,
} from '@directus/types';
import { refuseMaskedSecrets, USER_SECRET_FIELDS } from '../utils/masked-secrets.js';
import { ItemsService } from './items.js';

export class RevisionsService extends ItemsService {
	constructor(options: AbstractServiceOptions) {
		super('directus_revisions', options);
	}

	async revert(pk: PrimaryKey): Promise<void> {
		const revision = await super.readOne(pk);

		// 80 C: a revert would write one past its service's guards
		if (revision['collection'] === 'directus_user_identities') {
			throw new InvalidPayloadError({
				reason: `An identity revision can't be reverted`,
			});
		}

		if (revision['collection'] === 'directus_user_emails') {
			throw new InvalidPayloadError({
				reason: `An address revision can't be reverted`,
			});
		}

		if (!revision['data']) throw new InvalidPayloadError({ reason: `Revision doesn't contain data to revert to` });

		// 247 C: a revision holds the mask of every secret the account has
		if (revision['collection'] === 'directus_users') {
			refuseMaskedSecrets([revision['data']], USER_SECRET_FIELDS);
		}

		const service = new ItemsService(revision['collection'], {
			accountability: this.accountability,
			knex: this.knex,
			schema: this.schema,
		});

		await service.updateOne(revision['item'], revision['data']);
	}

	private setDefaultOptions(opts?: MutationOptions): MutationOptions {
		if (!opts) {
			return { autoPurgeCache: false, bypassLimits: true };
		}

		if (!('autoPurgeCache' in opts)) {
			opts.autoPurgeCache = false;
		}

		if (!('bypassLimits' in opts)) {
			opts.bypassLimits = true;
		}

		return opts;
	}

	override async createMany(data: Partial<Item>[], opts?: MutationOptions): Promise<PrimaryKey[]> {
		return super.createMany(data, this.setDefaultOptions(opts));
	}

	override async updateGroups(
		groups: UpdateGroup<Item>[],
		opts?: MutationOptions,
	): Promise<PrimaryKey[]> {
		return super.updateGroups(groups, this.setDefaultOptions(opts));
	}
}
