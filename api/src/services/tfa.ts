import { InvalidPayloadError } from '@directus/errors';
import type {
	AbstractServiceOptions,
	PrimaryKey,
	SchemaOverview,
} from '@directus/types';
import type { Knex } from 'knex';
import { authenticator } from 'otplib';
import {
	fetchContactEmail,
	isAddressProven,
} from '../auth/utils/stored-user-emails.js';
import getDatabase from '../database/index.js';
import { ItemsService } from './items.js';

export async function holdsSecondFactor(
	knex: Knex,
	userId: string,
): Promise<boolean> {
	const accountRow: { tfa_secret: string | null } | undefined = await knex
		.select('tfa_secret')
		.from('directus_users')
		.where('id', userId)
		.first();

	return Boolean(accountRow?.tfa_secret);
}

export class TFAService {
	knex: Knex;
	schema: SchemaOverview;
	itemsService: ItemsService;

	constructor(options: AbstractServiceOptions) {
		this.knex = options.knex || getDatabase();
		this.schema = options.schema;
		this.itemsService = new ItemsService('directus_users', options);
	}

	async verifyOTP(key: PrimaryKey, otp: string, secret?: string): Promise<boolean> {
		if (secret) {
			return authenticator.check(otp, secret);
		}

		const user = await this.knex.select('tfa_secret').from('directus_users').where({ id: key }).first();

		if (!user?.tfa_secret) {
			throw new InvalidPayloadError({ reason: `User "${key}" doesn't have TFA enabled` });
		}

		return authenticator.check(otp, user.tfa_secret);
	}

	/**
	 * 329 A: a reset keeps the TFA secret (328 A), so one set by who signed up with
	 * the address of someone else would lock its owner out.
	 *
	 * @throws InvalidPayloadError on an account without a contact address, or with
	 * one nobody verified, another of its addresses being verified or not
	 */
	private async readProvenContactAddress(key: PrimaryKey): Promise<string> {
		const contactRow = await fetchContactEmail(this.knex, String(key));

		if (!contactRow) {
			throw new InvalidPayloadError({
				reason: 'User must have a valid email to enable TFA',
			});
		}

		if (!await isAddressProven(this.knex, contactRow.id)) {
			throw new InvalidPayloadError({
				reason: 'Verify your contact address before enabling TFA',
			});
		}

		return contactRow.address;
	}

	async generateTFA(key: PrimaryKey): Promise<Record<string, string>> {
		const user = await this.knex
			.select('tfa_secret')
			.from('directus_users')
			.where({ id: key })
			.first();

		if (user?.tfa_secret !== null) {
			throw new InvalidPayloadError({ reason: 'TFA Secret is already set for this user' });
		}

		const contactAddress = await this.readProvenContactAddress(key);
		const secret = authenticator.generateSecret();
		const project = await this.knex.select('project_name').from('directus_settings').limit(1).first();

		return {
			secret,
			url: authenticator.keyuri(
				contactAddress,
				project?.project_name || 'Directus',
				secret,
			),
		};
	}

	/**
	 * Locks no address row: a delete of the contact address's last proof committing
	 * between the check and the write leaves TFA on an unverified contact.
	 */
	async enableTFA(key: PrimaryKey, otp: string, secret: string): Promise<void> {
		const user = await this.knex.select('tfa_secret').from('directus_users').where({ id: key }).first();

		if (user?.tfa_secret !== null) {
			throw new InvalidPayloadError({ reason: 'TFA Secret is already set for this user' });
		}

		await this.readProvenContactAddress(key);

		if (!authenticator.check(otp, secret)) {
			throw new InvalidPayloadError({ reason: `"otp" is invalid` });
		}

		await this.itemsService.updateOne(key, { tfa_secret: secret });
	}

	async disableTFA(key: PrimaryKey): Promise<void> {
		await this.itemsService.updateOne(key, { tfa_secret: null });
	}
}
