import type { UserEmail, UserIdentity } from '@directus/types';

/**
 * A user's emails or identities in the order the account is shown and mailed
 * by: the one flagged `primary` first, then the oldest, the smaller id first
 * on a tie, as the SQL reads order them. Rows read as their keys are skipped:
 * a reader reads its own only.
 */
export function sortAccountRows<AccountRow extends UserEmail | UserIdentity>(
	accountRows: (string | Partial<AccountRow> | null)[],
): Partial<AccountRow>[] {
	const readRows = accountRows.filter((accountRow) => {
		return typeof accountRow === 'object' && accountRow !== null;
	}) as Partial<UserEmail>[];

	return [...readRows].sort((left, right) => {
		if (Boolean(left.primary) !== Boolean(right.primary)) {
			return left.primary
				? -1
				: 1;
		}

		const leftCreated = String(left.date_created ?? '');
		const rightCreated = String(right.date_created ?? '');

		if (leftCreated !== rightCreated) {
			return leftCreated < rightCreated
				? -1
				: 1;
		}

		return String(left.id ?? '') < String(right.id ?? '')
			? -1
			: 1;
	}) as Partial<AccountRow>[];
}

/** A user's oldest identity */
export function findFirstIdentity(
	identities: (string | Partial<UserIdentity> | null)[],
): Partial<UserIdentity> | undefined {
	return sortAccountRows<UserIdentity>(identities)[0];
}
