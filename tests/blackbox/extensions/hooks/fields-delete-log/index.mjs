// A `fields.delete` action logger, for relational-alias-integrity.feature.
//
// Every extension here loads into every instance, so it logs only the fields
// of `delete_owner`, under the key `fields.delete/<collection>/<field>`. It
// writes through the instance's database: the action's own context can hold
// the transaction of the delete, already committed when the action fires.

const LOGGED_COLLECTION = 'delete_owner';

export default function registerHooks({ action }, { database }) {
	action('fields.delete.mutated', async ({ payload, collection }) => {
		if (collection !== LOGGED_COLLECTION) {
			return;
		}

		for (const deletedField of payload) {
			await database('tests_extensions_log').insert({
				key: `fields.delete/${collection}/${deletedField}`,
				value: '1',
			});
		}
	});
}
