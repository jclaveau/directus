import { InvalidPayloadError } from '@directus/errors';
import type {
	CreateEntries,
	PrimaryKey,
	UpdateEntries,
} from '@directus/types';
import type { Knex } from 'knex';

export type UpdateItems = (
	itemCollection: string,
	itemKeys: PrimaryKey[],
	itemData: Record<string, unknown>,
) => Promise<unknown>;

/**
 * The one-running-per-group index reads the copy: a row without it would
 * escape the index. The FK refuses a wrong copy too, this names the plan.
 */
export async function fillExclusiveGroupCopy(
	createEntries: CreateEntries,
	database: Knex,
): Promise<CreateEntries> {
	for (const createEntry of createEntries) {
		if (createEntry === null || !('data' in createEntry)) {
			continue;
		}

		const planKey = createEntry.data['plan'];

		// No plan: the NOT NULL refuses the insert.
		if (planKey === undefined) {
			continue;
		}

		if (typeof planKey !== 'number' && typeof planKey !== 'string') {
			throw new InvalidPayloadError({
				reason: `A subscription names its plan by id, not`
					+ ` ${JSON.stringify(planKey)}`,
			});
		}

		const soldPlan = await database('subscription_plans')
			.select('exclusive_group')
			.where('id', planKey)
			.first();

		// An unknown plan: the plan FK refuses the insert.
		if (soldPlan === undefined) {
			continue;
		}

		if (!('exclusive_group_copy' in createEntry.data)) {
			createEntry.data['exclusive_group_copy'] = soldPlan.exclusive_group;
			continue;
		}

		const givenCopy = createEntry.data['exclusive_group_copy'];
		const soldGroup = soldPlan.exclusive_group;

		// A form or a query string sends the id as text.
		const isSameGroup = givenCopy === null || soldGroup === null
			? givenCopy === soldGroup
			: String(givenCopy) === String(soldGroup);

		if (!isSameGroup) {
			throw new InvalidPayloadError({
				reason: `"exclusive_group_copy" copies the group of plan`
					+ ` ${JSON.stringify(planKey)}:`
					+ ` ${JSON.stringify(soldGroup)},`
					+ ` not ${JSON.stringify(givenCopy)}`,
			});
		}
	}

	return createEntries;
}

/**
 * A null copy matches no FK row (MATCH SIMPLE): a plan joining a group from
 * none cascades nothing, so its subscriptions get the group here. The plan
 * moves first, for the FK to find (plan, group). Group to group cascades.
 */
export async function copyJoinedExclusiveGroup(
	updateEntries: UpdateEntries,
	database: Knex,
	updateItems: UpdateItems,
): Promise<UpdateEntries> {
	for (const updateEntry of updateEntries) {
		if (!('data' in updateEntry)) {
			continue;
		}

		const joinedGroup = updateEntry.data['exclusive_group'];

		if (joinedGroup === undefined || joinedGroup === null) {
			continue;
		}

		if (typeof joinedGroup !== 'number' && typeof joinedGroup !== 'string') {
			throw new InvalidPayloadError({
				reason: `A plan names its exclusive group by id, not`
					+ ` ${JSON.stringify(joinedGroup)}`,
			});
		}

		const joiningPlans = await database('subscription_plans')
			.select('id')
			.whereIn('id', updateEntry.keys)
			.whereNull('exclusive_group')
			.orderBy('id');

		if (joiningPlans.length === 0) {
			continue;
		}

		const joiningPlanKeys = joiningPlans.map((joiningPlan) => {
			return joiningPlan.id as PrimaryKey;
		});

		await updateItems('subscription_plans', joiningPlanKeys, {
			exclusive_group: joinedGroup,
		});

		const copyingSubscriptions = await database('subscriptions')
			.select('id')
			.whereIn('plan', joiningPlanKeys)
			.whereNull('exclusive_group_copy')
			.orderBy('id');

		if (copyingSubscriptions.length === 0) {
			continue;
		}

		await updateItems(
			'subscriptions',
			copyingSubscriptions.map((copyingSubscription) => {
				return copyingSubscription.id as PrimaryKey;
			}),
			{ exclusive_group_copy: joinedGroup },
		);
	}

	return updateEntries;
}
