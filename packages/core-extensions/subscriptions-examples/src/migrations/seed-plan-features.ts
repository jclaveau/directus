import { defineMigration } from '@directus/extensions-sdk/scalabus';

/**
 * Named after the bundle's `20261203A-add-plan-features`, so the column
 * exists when the seeded plans get their card lines.
 */
export const EXAMPLES_PLAN_FEATURES: Record<string, string[]> = {
	Basic: ['1 seat', 'Email support'],
	Team: ['3 seats', 'Shared workspace', 'Email support'],
	Pro: ['10 seats', 'Shared workspace', 'Priority support'],
};

export const seedPlanFeatures = defineMigration('20261203B-seed-plan-features', {
	async up(knex) {
		for (const [planName, planFeatures] of Object.entries(
			EXAMPLES_PLAN_FEATURES,
		)) {
			await knex('subscription_plans')
				.where('name', planName)
				.whereLike('code', `${planName.toLowerCase()}-%`)
				.update({ features: JSON.stringify(planFeatures) });
		}
	},

	async down(knex) {
		for (const planName of Object.keys(EXAMPLES_PLAN_FEATURES)) {
			await knex('subscription_plans')
				.where('name', planName)
				.whereLike('code', `${planName.toLowerCase()}-%`)
				.update({ features: null });
		}
	},
});
