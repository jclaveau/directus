import type { Knex } from 'knex';
import { getHelpers } from '../helpers/index.js';

/**
 * 223 B: a project installed from now on is named Scalabus until it names
 * itself. A project_name already stored, "Directus" included, is kept.
 */
export async function up(knex: Knex): Promise<void> {
	await getHelpers(knex).schema.changeToType(
		'directus_settings',
		'project_name',
		'string',
		{ nullable: false, default: 'Scalabus', length: 100 },
	);
}

export async function down(knex: Knex): Promise<void> {
	await getHelpers(knex).schema.changeToType(
		'directus_settings',
		'project_name',
		'string',
		{ nullable: false, default: 'Directus', length: 100 },
	);
}
