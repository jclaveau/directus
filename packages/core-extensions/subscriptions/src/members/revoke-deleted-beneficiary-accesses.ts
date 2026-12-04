import type { AbstractService, PrimaryKey } from '@directus/types';
import type { Knex } from 'knex';
import { listResumedChainIds } from './subscription-chain.js';

type DeletedBeneficiaries = {
	trx: Knex;
	accessService: AbstractService;
	beneficiaryKeys: PrimaryKey[];
};

/**
 * A deleted beneficiary row takes its access along. An access a row left in
 * place still shares, a resumed subscription's, stays: that row grants it.
 */
export async function revokeDeletedBeneficiaryAccesses({
	trx,
	accessService,
	beneficiaryKeys,
}: DeletedBeneficiaries): Promise<void> {
	const deletedAccessRows = await trx('subscription_beneficiaries')
		.distinct('access')
		.whereIn('id', beneficiaryKeys)
		.whereNotNull('access')
		.orderBy('access');

	for (const { access: deletedAccess } of deletedAccessRows) {
		const sharingBeneficiary = await trx('subscription_beneficiaries')
			.first('id')
			.where('access', deletedAccess)
			.whereNotIn('id', beneficiaryKeys);

		if (sharingBeneficiary === undefined) {
			await accessService.deleteOne(deletedAccess);
		}
	}
}

/**
 * The seats the same users hold on the rows a Mollie resume carries on: a
 * beneficiary removed from the listed row leaves the whole chain, or the
 * access its resumed row shares would outlive the remove.
 */
export async function listResumedChainSeatKeys(
	trx: Knex,
	beneficiaryKeys: PrimaryKey[],
): Promise<number[]> {
	const deletedSeats = await trx('subscription_beneficiaries')
		.select('subscription', 'user')
		.whereIn('id', beneficiaryKeys)
		.whereNotNull('user')
		.orderBy('id');

	const chainSeatKeys: number[] = [];

	for (const deletedSeat of deletedSeats) {
		const resumedIds = await listResumedChainIds(trx, deletedSeat.subscription);

		if (resumedIds.length === 0) {
			continue;
		}

		chainSeatKeys.push(...await trx('subscription_beneficiaries')
			.whereIn('subscription', resumedIds)
			.where('user', deletedSeat.user)
			.whereNotIn('id', beneficiaryKeys)
			.orderBy('id')
			.pluck('id'));
	}

	return chainSeatKeys;
}
