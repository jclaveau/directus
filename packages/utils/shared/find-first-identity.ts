import type { UserIdentity } from '@directus/types';

/**
 * The identity an account is shown and mailed by: the one flagged `primary`,
 * else the oldest, the smaller id first on a tie, as the SQL read of
 * `UserIdentitiesService.readFirstIdentity` orders them. Identities read as
 * their keys are skipped: a reader reads its own identities only.
 */
export function findFirstIdentity(
	identities: (string | Partial<UserIdentity> | null)[],
): Partial<UserIdentity> | undefined {
	const identityRows = identities.filter((identity) => {
		return typeof identity === 'object' && identity !== null;
	}) as Partial<UserIdentity>[];

	return [...identityRows].sort((left, right) => {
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
	})[0];
}
