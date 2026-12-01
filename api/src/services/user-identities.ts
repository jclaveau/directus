import { InvalidPayloadError, RecordNotUniqueError } from '@directus/errors';
import type {
	AbstractServiceOptions,
	MutationOptions,
	PrimaryKey,
	UpdateGroup,
} from '@directus/types';
import { FailedValidationError } from '@directus/validation';
import Joi from 'joi';
import type { Knex } from 'knex';
import {
	EMAIL_IDENTITY_KIND,
	IDENTITIES_COLLECTION,
} from '../auth/utils/user-identities.js';
import type { UserIdentity } from '../types/index.js';
import {
	flushResponseCacheAfterCommit,
} from '../utils/clear-caches-after-commit.js';
import { ItemsService } from './items.js';

/**
 * Point 1 B: an account's first identity first, the one flagged `primary`,
 * else the oldest, the smaller id on a tie; `findFirstIdentity` of
 * `@directus/utils` orders identities read in memory the same way.
 */
const FIRST_IDENTITY_ORDER: { column: string; order: 'asc' | 'desc' }[] = [
	{ column: 'primary', order: 'desc' },
	{ column: 'date_created', order: 'asc' },
	{ column: 'id', order: 'asc' },
];

/** The only key of an identity its owner writes after it is added */
const PATCHABLE_IDENTITY_KEYS = ['primary'];

/**
 * Rule 15 B: the keys a write changes the account's identities by; the SSO
 * fields and a rotated refresh token flush nothing, sso-identity flushing on
 * a changed address itself.
 */
const FLUSHING_IDENTITY_KEYS = ['kind', 'value', 'primary', 'user'];

/** Point 6 C: a nested or direct identity update writes `primary` only */
export function refuseUnpatchableIdentityKeys(
	identityRows: Partial<UserIdentity>[],
): void {
	for (const identityRow of identityRows) {
		const refusedKey = Object.keys(identityRow).find((identityKey) => {
			return identityKey !== 'id'
				&& !PATCHABLE_IDENTITY_KEYS.includes(identityKey);
		});

		if (refusedKey !== undefined) {
			throw new InvalidPayloadError({
				reason: `You can't change the ${JSON.stringify(refusedKey)} value manually`,
			});
		}
	}

	refuseNonBooleanPrimary(identityRows);
}

/** Point 18 A: Directus casts no type on write, a string "false" is truthy */
export function refuseNonBooleanPrimary(
	identityRows: Partial<UserIdentity>[],
): void {
	const castedRow = identityRows.find((identityRow) => {
		return identityRow.primary !== undefined
			&& typeof identityRow.primary !== 'boolean';
	});

	if (castedRow !== undefined) {
		throw new InvalidPayloadError({ reason: '"primary" must be a boolean' });
	}
}

/** Point 19 A: the address is the identity's `value` */
export function refuseInvalidEmails(emailAddresses: string[]): void {
	const emailSchema = Joi.string().email()
		.required();

	for (const emailAddress of emailAddresses) {
		const { error } = emailSchema.validate(emailAddress);

		if (error) {
			throw new FailedValidationError({
				field: 'value',
				type: 'email',
				path: [],
			});
		}
	}
}

/**
 * Point 2 A: the identity rules hold for every writer of
 * `directus_user_identities`, the users endpoints, an extension or a flow.
 */
export class UserIdentitiesService extends ItemsService<UserIdentity> {
	constructor(options: AbstractServiceOptions) {
		super(IDENTITIES_COLLECTION, options);
	}

	/** Point 1 B: the identity the account is shown and mailed by */
	async readFirstIdentity(userId: string): Promise<UserIdentity | undefined> {
		return await this.knex
			.select<UserIdentity>('*')
			.from(IDENTITIES_COLLECTION)
			.where('user', userId)
			.orderBy(FIRST_IDENTITY_ORDER)
			.first();
	}

	/**
	 * Point 8 A: the address an account is mailed at, from its first identity
	 * holding one. An email identity's address is its value, an SSO one's the
	 * `email` its provider sent.
	 */
	async readPasswordAddress(userId: string): Promise<string | null> {
		type AddressRow = Pick<UserIdentity, 'kind' | 'value' | 'provider_email'>;

		const identityRows: AddressRow[] = await this.knex
			.select('kind', 'value', 'provider_email')
			.from(IDENTITIES_COLLECTION)
			.where('user', userId)
			.orderBy(FIRST_IDENTITY_ORDER);

		for (const identityRow of identityRows) {
			const identityAddress = identityRow.kind === EMAIL_IDENTITY_KIND
				? identityRow.value
				: identityRow.provider_email;

			if (identityAddress) {
				return identityAddress;
			}
		}

		return null;
	}

	/**
	 * The email identity a password login is made with: a verified one, or the
	 * account's first identity whatever its `verified`. One statement reads the
	 * account's identities in the first-identity order.
	 */
	async readPasswordLoginIdentity(
		emailAddress: string,
	): Promise<UserIdentity | undefined> {
		const loweredAddress = emailAddress.toLowerCase();

		const accountRows: UserIdentity[] = await this.knex
			.select('*')
			.from(IDENTITIES_COLLECTION)
			.whereIn(
				'user',
				this.knex
					.select('user')
					.from(IDENTITIES_COLLECTION)
					.where('kind', EMAIL_IDENTITY_KIND)
					.andWhereRaw('LOWER(??) = ?', ['value', loweredAddress]),
			)
			.orderBy(FIRST_IDENTITY_ORDER);

		const emailIdentity = accountRows.find((accountRow) => {
			return accountRow.kind === EMAIL_IDENTITY_KIND
				&& accountRow.value.toLowerCase() === loweredAddress;
		});

		if (emailIdentity?.verified || emailIdentity === accountRows[0]) {
			return emailIdentity;
		}

		return undefined;
	}

	/**
	 * An address belongs to one account only, case aside.
	 *
	 * @throws RecordNotUniqueError
	 */
	async checkUniqueEmails(emailAddresses: string[]): Promise<void> {
		const loweredAddresses = emailAddresses.map((emailAddress) => {
			return emailAddress.toLowerCase();
		});

		const duplicates = loweredAddresses.filter((value, index, array) => {
			return array.indexOf(value) !== index;
		});

		if (duplicates.length) {
			throw new RecordNotUniqueError({
				collection: IDENTITIES_COLLECTION,
				field: 'value',
				value: `[${String(duplicates)}]`,
			});
		}

		// TODO(#610): SQLite's LOWER folds ASCII only, `ÉVE@x.io` misses `éve@x.io`
		const heldRows = await this.knex
			.select('value')
			.from(IDENTITIES_COLLECTION)
			.where('kind', EMAIL_IDENTITY_KIND)
			.whereRaw(
				`LOWER(??) IN (${loweredAddresses.map(() => '?')})`,
				['value', ...loweredAddresses],
			);

		if (heldRows.length) {
			throw new RecordNotUniqueError({
				collection: IDENTITIES_COLLECTION,
				field: 'value',
				value: `[${String(loweredAddresses)}]`,
			});
		}
	}

	override async createMany(
		data: Partial<UserIdentity>[],
		opts: MutationOptions = {},
	): Promise<PrimaryKey[]> {
		try {
			refuseNonBooleanPrimary(data);

			const emailAddresses = data
				.filter((identityRow) => identityRow.kind === EMAIL_IDENTITY_KIND)
				.map((identityRow) => identityRow.value!);

			if (emailAddresses.length > 0) {
				refuseInvalidEmails(emailAddresses);
				await this.checkUniqueEmails(emailAddresses);
			}
		}
		catch (error: any) {
			opts.preMutationError ??= error;
		}

		const writtenKeys = await super.createMany(data, opts);

		// Point 3 A: `$CURRENT_USER` filter contexts read the identities untagged
		await flushResponseCacheAfterCommit(this.knex, this.cache, opts);

		return writtenKeys;
	}

	override async updateGroups(
		groups: UpdateGroup<UserIdentity>[],
		opts: MutationOptions = {},
	): Promise<PrimaryKey[]> {
		// The api's own writes, with no accountability, set `verified` and the
		// SSO fields
		if (this.accountability !== null) {
			for (const { data, keys } of groups) {
				try {
					refuseUnpatchableIdentityKeys([data]);
				}
				catch (error: any) {
					opts.preMutationErrorsByKey ??= new Map();

					for (const key of keys) {
						if (!opts.preMutationErrorsByKey.has(String(key))) {
							opts.preMutationErrorsByKey.set(String(key), error);
						}
					}
				}
			}
		}

		const writtenKeys = await super.updateGroups(groups, opts);

		// Point 3 A: `$CURRENT_USER` filter contexts read the identities untagged
		if (groups.some(({ data }) => {
			return Object.keys(data).some((identityKey) => {
				return FLUSHING_IDENTITY_KEYS.includes(identityKey);
			});
		})) {
			await flushResponseCacheAfterCommit(this.knex, this.cache, opts);
		}

		return writtenKeys;
	}

	/**
	 * Rule 17 A: an identity flagged primary unflags the account's other ones,
	 * in the update's transaction, whoever writes it: the partial unique index
	 * holds one primary per account.
	 */
	protected override async validateGroupsToUpdate(
		groups: UpdateGroup<UserIdentity>[],
		trx: Knex,
	): Promise<void> {
		const flaggedKeys = groups
			.filter(({ data }) => data.primary === true)
			.flatMap(({ keys }) => keys);

		if (flaggedKeys.length === 0) {
			return;
		}

		const otherPrimaryRows: { id: string }[] = await trx
			.select('id')
			.from(IDENTITIES_COLLECTION)
			.where('primary', true)
			.whereNotIn('id', flaggedKeys)
			.whereIn(
				'user',
				trx.select('user').from(IDENTITIES_COLLECTION)
					.whereIn('id', flaggedKeys),
			);

		if (otherPrimaryRows.length === 0) {
			return;
		}

		// Through the service: a flow on the identities' update sees each row
		// that loses its flag
		await new UserIdentitiesService({
			knex: trx,
			schema: this.schema,
			accountability: null,
		}).updateMany(otherPrimaryRows.map(({ id }) => id), { primary: false });
	}

	override async deleteMany(
		keys: PrimaryKey[],
		opts: MutationOptions = {},
	): Promise<PrimaryKey[]> {
		const writtenKeys = await super.deleteMany(keys, opts);

		// Point 3 A: `$CURRENT_USER` filter contexts read the identities untagged
		await flushResponseCacheAfterCommit(this.knex, this.cache, opts);

		return writtenKeys;
	}

	/**
	 * Point 6 A: an account keeps at least one identity. Rule 14 A: its rows
	 * are locked in the delete's transaction, so of two deletes of an account's
	 * last two identities, the one committing second is refused.
	 *
	 * @throws InvalidPayloadError naming the account's last identity
	 */
	protected override async validateKeysToDelete(
		keys: PrimaryKey[],
		_opts: MutationOptions,
		trx: Knex,
	): Promise<void> {
		// TODO(#610): SQLite ignores FOR UPDATE, so two concurrent deletes of one
		// account's identities both read the rows before either deletes
		const accountRows: { id: string; user: string }[] = await trx
			.select('id', 'user')
			.from(IDENTITIES_COLLECTION)
			.whereIn(
				'user',
				trx.select('user').from(IDENTITIES_COLLECTION)
					.whereIn('id', keys),
			)
			.forUpdate();

		const deletedIds = keys.map((key) => String(key));

		const lastRow = accountRows.find((accountRow) => {
			return deletedIds.includes(accountRow.id)
				&& accountRows.every((keptRow) => {
					return keptRow.user !== accountRow.user
						|| deletedIds.includes(keptRow.id);
				});
		});

		if (lastRow !== undefined) {
			throw new InvalidPayloadError({
				reason: `The identity ${JSON.stringify(lastRow.id)} is the account's`
					+ ' last identity',
			});
		}
	}
}
