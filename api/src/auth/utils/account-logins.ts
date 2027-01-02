import type { Knex } from 'knex';
import { findProviderNameByKind } from '../auth-providers.js';
import { listPasswordProviderNames, toProviderLabel } from './provider-labels.js';
import { EMAILS_COLLECTION } from './stored-user-emails.js';
import {
	IDENTITIES_COLLECTION,
	MAIL_LINK_IDENTITY_KIND,
} from './stored-user-identities.js';

/**
 * The names of the configured providers an account logs in with, the password
 * one last: `['google', 'email']`.
 */
export async function listAccountProviders(
	knex: Knex,
	userId: string,
): Promise<string[]> {
	const identityRows = await fetchLoginIdentities(knex, userId);

	const providerNames = identityRows
		.map(({ kind }) => findProviderNameByKind(kind))
		.filter((providerName) => providerName !== undefined);

	const accountRow: { password: string | null } | undefined = await knex
		.select('password')
		.from('directus_users')
		.where('id', userId)
		.first();

	const passwordProviderNames = accountRow?.password
		? listPasswordProviderNames().slice(0, 1)
		: [];

	return [...new Set([...providerNames, ...passwordProviderNames])];
}

/** A login an account opens with, as the reset page lists it */
export type OtherLogin = {
	/** The label of an SSO provider, none on a plain address */
	provider?: string;
	address?: string;
};

/**
 * 327 B: what opens an account besides its contact address and its password:
 * `[{ address: 'old@x.io' }, { provider: 'Google', address: 'vic@x.io' }]`.
 * Readable in the browser: no identity value.
 */
export async function listOtherLogins(
	knex: Knex,
	userId: string,
): Promise<OtherLogin[]> {
	const addressRows: { id: string; address: string; contact: boolean }[] =
		await knex
			.select('id', 'address', 'contact')
			.from(EMAILS_COLLECTION)
			.where('user', userId)
			.orderBy('address');

	const identityRows = await fetchLoginIdentities(knex, userId);

	const passwordProviderNames = listPasswordProviderNames();

	const ssoLogins = identityRows.flatMap(({ kind, email }) => {
		const providerName = findProviderNameByKind(kind);

		if (
			providerName === undefined
			|| passwordProviderNames.includes(providerName)
		) {
			return [];
		}

		const matchedAddress = addressRows.find(({ id }) => id === email)?.address;

		return [{
			provider: toProviderLabel(providerName),
			...matchedAddress !== undefined && { address: matchedAddress },
		}];
	});

	return [
		...addressRows
			.filter(({ contact }) => !contact)
			.map(({ address }) => ({ address })),
		...ssoLogins,
	];
}

/** f: a mail-link identity logs in to nothing */
async function fetchLoginIdentities(
	knex: Knex,
	userId: string,
): Promise<{ kind: string; email: string | null }[]> {
	return await knex
		.select('kind', 'email')
		.from(IDENTITIES_COLLECTION)
		.where('user', userId)
		.whereNot('kind', MAIL_LINK_IDENTITY_KIND)
		.orderBy([
			{ column: 'date_created', order: 'asc' },
			{ column: 'id', order: 'asc' },
		]);
}
