import type { Knex } from 'knex';
import type { UserIdentity } from '../../types/index.js';

export const IDENTITIES_COLLECTION = 'directus_user_identities';
export const PASSWORD_IDENTITY_KIND = 'password';

/**
 * The identity of that kind and value, case aside: the unique index on
 * `(kind, lower(value))` holds at most one.
 */
export async function fetchIdentityByKindValue(
	knex: Knex,
	identityKind: string,
	identityValue: string,
): Promise<UserIdentity | undefined> {
	return await knex
		.select<UserIdentity>('*')
		.from(IDENTITIES_COLLECTION)
		.where('kind', identityKind)
		.andWhereRaw('LOWER(??) = ?', ['value', identityValue.toLowerCase()])
		.first();
}

export async function fetchIdentityById(
	knex: Knex,
	identityId: string,
): Promise<UserIdentity | undefined> {
	return await knex
		.select<UserIdentity>('*')
		.from(IDENTITIES_COLLECTION)
		.where('id', identityId)
		.first();
}

/**
 * Narrows `identityAlias` to the account's first identity: the one flagged
 * `primary`, else the oldest.
 */
export function whereFirstIdentity(
	knex: Knex,
	builder: Knex.QueryBuilder,
	identityAlias: string,
): Knex.QueryBuilder {
	const flaggedSubquery = knex({ flagged: IDENTITIES_COLLECTION })
		.select(knex.raw('1'))
		.where('flagged.user', knex.ref(`${identityAlias}.user`))
		.andWhere('flagged.primary', true);

	const olderSubquery = knex({ older: IDENTITIES_COLLECTION })
		.select(knex.raw('1'))
		.where('older.user', knex.ref(`${identityAlias}.user`))
		.andWhere((olderBuilder) => {
			olderBuilder
				.where('older.date_created', '<', knex.ref(`${identityAlias}.date_created`))
				.orWhere((tieBuilder) => {
					tieBuilder
						.where('older.date_created', knex.ref(`${identityAlias}.date_created`))
						.andWhere('older.id', '<', knex.ref(`${identityAlias}.id`));
				});
		});

	return builder.where((firstBuilder) => {
		firstBuilder
			.where(`${identityAlias}.primary`, true)
			.orWhere((oldestBuilder) => {
				oldestBuilder
					.whereNotExists(flaggedSubquery)
					.whereNotExists(olderSubquery);
			});
	});
}

/**
 * The password identity a password login is made with: the account's first
 * identity whatever its `verified`, or any verified password identity.
 */
export async function fetchPasswordLoginIdentity(
	knex: Knex,
	emailAddress: string,
): Promise<UserIdentity | undefined> {
	return await knex
		.select<UserIdentity>('identity.*')
		.from({ identity: IDENTITIES_COLLECTION })
		.where('identity.kind', PASSWORD_IDENTITY_KIND)
		.andWhereRaw('LOWER(??) = ?', ['identity.value', emailAddress.toLowerCase()])
		.andWhere((builder) => {
			builder
				.where('identity.verified', true)
				.orWhere((firstBuilder) => {
					whereFirstIdentity(knex, firstBuilder, 'identity');
				});
		})
		.first();
}

/**
 * Point 8 A: the address an account is mailed at, from its identity flagged
 * `primary`, else the oldest holding one. A password identity's address is
 * its value, an SSO one's the `email` its provider sent.
 */
export async function fetchPasswordAddress(
	knex: Knex,
	userId: string,
): Promise<string | null> {
	type AddressRow = Pick<UserIdentity, 'kind' | 'value' | 'provider_email'>;

	const identityRows: AddressRow[] = await knex
		.select('kind', 'value', 'provider_email')
		.from(IDENTITIES_COLLECTION)
		.where('user', userId)
		.orderBy([
			{ column: 'primary', order: 'desc' },
			{ column: 'date_created', order: 'asc' },
			{ column: 'id', order: 'asc' },
		]);

	for (const identityRow of identityRows) {
		const identityAddress = identityRow.kind === PASSWORD_IDENTITY_KIND
			? identityRow.value
			: identityRow.provider_email;

		if (identityAddress) {
			return identityAddress;
		}
	}

	return null;
}
