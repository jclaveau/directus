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

		const leftCreated = readSortableDate(left.date_created);
		const rightCreated = readSortableDate(right.date_created);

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

/**
 * node-pg reads a timestamp as a Date, whose String() starts with the weekday:
 * its ISO form orders by time, as the string the other drivers read does
 */
function readSortableDate(createdDate: unknown): string {
	return createdDate instanceof Date
		? createdDate.toISOString()
		: String(createdDate ?? '');
}

/** A user's oldest identity it logs in by: a mail-link one proves an address */
export function findFirstIdentity(
	identities: (string | Partial<UserIdentity> | null)[],
): Partial<UserIdentity> | undefined {
	return sortAccountRows<UserIdentity>(identities)
		.find(({ kind }) => kind !== 'mail-link');
}
