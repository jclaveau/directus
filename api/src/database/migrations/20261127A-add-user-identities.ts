import { useEnv } from '@directus/env';
import { systemRelationRows } from '@directus/system-data';
import { randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
import { listAuthProviderNames } from '../../utils/list-auth-provider-names.js';

const EMAILS_TABLE = 'directus_user_emails';
const IDENTITIES_TABLE = 'directus_user_identities';
const AUTH_EVENTS_TABLE = 'directus_auth_events';
const ADDRESS_INDEX_NAME = 'directus_user_emails_address_unique';
const CONTACT_INDEX_NAME = 'directus_user_emails_user_contact_unique';

/** A migration keeps its own copy: the api's constant may change */
const MAIL_LINK_IDENTITY_KIND = 'mail-link';
const IDENTITY_INDEX_NAME = 'directus_user_identities_kind_value_unique';
const UPSTREAM_DEFAULT_PROVIDER = 'default';
const PASSWORD_PROTOCOLS = ['password', 'local'];
const INSERT_CHUNK_SIZE = 1000;
const LEGACY_EMAIL_LENGTH = 128;

const DROPPED_USER_COLUMNS = [
	'email',
	'external_identifier',
	'provider',
	'auth_data',
];

type LegacyUserRow = {
	id: string;
	email: string | null;
	provider: string | null;
	external_identifier: string | null;
	auth_data: unknown;
};

type EmailRow = {
	id: string;
	user: string;
	address: string;
	contact: boolean;
	date_created: Date;
};

type IdentityRow = {
	id: string;
	user: string;
	kind: string;
	value: string;
	email: string | null;
	date_created: Date;
	auth_data: unknown;
};

/**
 * 168 A: each email address of an account is a row of `directus_user_emails`,
 * the one flagged `contact` shown first, and each SSO identifier a row of
 * `directus_user_identities`, pointing at the address its provider proved. A
 * session names the identity that opened it, none for a password or a share.
 * 174 B: `directus_auth_events` logs the addresses moving between accounts.
 *
 * An instance holding one address or one identifier twice, case aside, is
 * refused rather than merged: which account keeps it is its owner's call.
 */
export async function up(knex: Knex): Promise<void> {
	const legacyRows: LegacyUserRow[] = await knex
		.select('id', 'email', 'provider', 'external_identifier', 'auth_data')
		.from('directus_users');

	const passwordProviders = listPasswordProviders();

	refuseDroppedPasswordUserData(legacyRows, passwordProviders);

	const { emailRows, identityRows } = toAccountRows(
		legacyRows,
		passwordProviders,
	);

	refuseUsersWithoutLogin(legacyRows, emailRows, identityRows);

	refuseDuplicates([
		...emailRows.map((emailRow) => {
			return { user: emailRow.user, heldKey: ['email', emailRow.address] };
		}),
		...identityRows.map((identityRow) => {
			return {
				user: identityRow.user,
				heldKey: [identityRow.kind, identityRow.value],
			};
		}),
	]);

	const userPermissions: PermissionRow[] = await knex
		.select('id', 'policy', 'action', 'permissions', 'validation', 'fields')
		.from('directus_permissions')
		.where('collection', 'directus_users');

	refuseUserCreateEmailRules(userPermissions);
	await refuseDroppedColumnRules(knex);

	await createAccountTables(knex);

	await knex.schema.alterTable('directus_sessions', (table) => {
		table.uuid('identity')
			.references('id')
			.inTable(IDENTITIES_TABLE)
			.onDelete('CASCADE');
	});

	await insertRows(knex, EMAILS_TABLE, emailRows);
	await insertRows(knex, IDENTITIES_TABLE, identityRows);
	await setSessionIdentities(knex);

	await migratePermissionFields(knex, userPermissions);
	await rewriteCurrentUserEmailRules(knex);
	await rewriteFieldValidations(knex, rewriteEmailRule);

	await knex.schema.alterTable('directus_users', (table) => {
		table.dropColumn('email');
		table.dropColumn('provider');
		table.dropColumn('external_identifier');
		table.dropColumn('auth_data');
	});
}

export async function down(knex: Knex): Promise<void> {
	const emailRows: EmailRow[] = await knex(EMAILS_TABLE)
		.select('*')
		.orderBy('user');

	// A mail-link identity proved an address upstream never verified: dropped
	const identityRows: IdentityRow[] = await knex(IDENTITIES_TABLE)
		.select('*')
		.whereNot('kind', MAIL_LINK_IDENTITY_KIND)
		.orderBy('user');

	refuseUnrevertibleUsers(emailRows, identityRows);

	const legacyByUser = toLegacyRows(emailRows, identityRows);

	await knex.schema.alterTable('directus_users', (table) => {
		table.string('email', LEGACY_EMAIL_LENGTH).unique();

		table.string('provider', 128).notNullable()
			.defaultTo(UPSTREAM_DEFAULT_PROVIDER);

		table.string('external_identifier').unique();
		table.json('auth_data');
	});

	for (const [userId, legacyRow] of legacyByUser) {
		await knex('directus_users').update(legacyRow)
			.where('id', userId);
	}

	await knex.schema.alterTable('directus_sessions', (table) => {
		table.dropForeign(['identity']);
		table.dropColumn('identity');
	});

	await revertPermissionFields(knex);
	await rewriteFieldValidations(knex, restoreEmailRule);
	await knex.schema.dropTable(AUTH_EVENTS_TABLE);
	await knex.schema.dropTable(IDENTITIES_TABLE);
	await knex.schema.dropTable(EMAILS_TABLE);
}

async function createAccountTables(knex: Knex): Promise<void> {
	await knex.schema.createTable(EMAILS_TABLE, (table) => {
		table.uuid('id').primary()
			.notNullable();

		table.uuid('user')
			.notNullable()
			.references('id')
			.inTable('directus_users')
			.onDelete('CASCADE')
			.index();

		table.string('address', 255).notNullable();

		table.boolean('contact').notNullable()
			.defaultTo(false);

		table.timestamp('date_created', { useTz: true })
			.notNullable()
			.defaultTo(knex.fn.now());
	});

	// TODO(#610): MariaDB has no expression index: this throws there, and its
	// DDL commits on its own, so the table it leaves fails the next run's create.
	// A generated lower(address) column is needed
	await knex.raw(
		`CREATE UNIQUE INDEX ?? ON ?? (lower(??))`,
		[ADDRESS_INDEX_NAME, EMAILS_TABLE, 'address'],
	);

	// TODO(#610): MariaDB has no partial index
	await knex.raw(
		`CREATE UNIQUE INDEX ?? ON ?? (??) WHERE ??`,
		[CONTACT_INDEX_NAME, EMAILS_TABLE, 'user', 'contact'],
	);

	await knex.schema.createTable(IDENTITIES_TABLE, (table) => {
		table.uuid('id').primary()
			.notNullable();

		table.uuid('user')
			.notNullable()
			.references('id')
			.inTable('directus_users')
			.onDelete('CASCADE')
			.index();

		table.string('kind', 128).notNullable();
		table.string('value', 255).notNullable();

		// Null: its provider proved no address
		table.uuid('email')
			.references('id')
			.inTable(EMAILS_TABLE)
			.onDelete('CASCADE')
			.index();

		table.timestamp('date_created', { useTz: true })
			.notNullable()
			.defaultTo(knex.fn.now());

		// 91 A': the admin who verified an address, null for the api's own flows
		table.uuid('user_verified')
			.references('id')
			.inTable('directus_users')
			.onDelete('SET NULL');

		table.json('auth_data');
		table.jsonb('user_info');
		table.text('scope');
	});

	// TODO(#610): as the address index above
	await knex.raw(
		`CREATE UNIQUE INDEX ?? ON ?? (??, lower(??))`,
		[IDENTITY_INDEX_NAME, IDENTITIES_TABLE, 'kind', 'value'],
	);

	// No foreign key: an event outlives the accounts it names
	await knex.schema.createTable(AUTH_EVENTS_TABLE, (table) => {
		table.increments('id');

		table.string('event', 64).notNullable();
		table.string('address', 255);

		table.uuid('from_user').index();
		table.uuid('to_user').index();

		// 302 B: who made the request, the owner or an admin, and from where
		table.uuid('user_created');
		table.string('ip', 50);

		table.timestamp('date', { useTz: true })
			.notNullable()
			.defaultTo(knex.fn.now());
	});
}

async function insertRows(
	knex: Knex,
	tableName: string,
	tableRows: Record<string, unknown>[],
): Promise<void> {
	for (let start = 0; start < tableRows.length; start += INSERT_CHUNK_SIZE) {
		await knex(tableName)
			.insert(tableRows.slice(start, start + INSERT_CHUNK_SIZE));
	}
}

type PermissionRow = {
	id: number;
	policy: string;
	action: string;
	permissions: string | Record<string, unknown> | null;
	validation: string | Record<string, unknown> | null;
	fields: string | null;
};

/**
 * Point 11 A: a permission listing `email` on directus_users lists the
 * `emails` alias instead. 86 C': a read rule on `email` reads the `address` of
 * the user's emails instead. 109 B: each users read permission maps each
 * dropped column it reads on its own, see `mapReadColumns`, the grants it adds
 * filtered by its own users rule.
 */
async function migratePermissionFields(
	knex: Knex,
	userPermissions: PermissionRow[],
): Promise<void> {
	const insertedGrantKeys = new Set<string>();

	for (const permissionRow of userPermissions) {
		const permissionFields = (permissionRow.fields ?? '').split(',');
		const readsAllFields = permissionFields.includes('*');

		const droppedColumns = readsAllFields
			? [...DROPPED_USER_COLUMNS]
			: DROPPED_USER_COLUMNS.filter((droppedColumn) => {
				return permissionFields.includes(droppedColumn);
			});

		const columnMapping = permissionRow.action === 'read'
			? mapReadColumns(droppedColumns)
			: mapWriteColumns(droppedColumns);

		const firstDroppedColumn = permissionFields.find((permissionField) => {
			return DROPPED_USER_COLUMNS.includes(permissionField);
		});

		if (!readsAllFields && firstDroppedColumn) {
			// The first dropped column's place takes the fields mapped
			const migratedFields = permissionFields.flatMap((permissionField) => {
				if (!DROPPED_USER_COLUMNS.includes(permissionField)) {
					return [permissionField];
				}

				return permissionField === firstDroppedColumn
					? columnMapping.userFields
					: [];
			});

			await knex('directus_permissions')
				.update({ fields: migratedFields.join(',') })
				.where('id', permissionRow.id);
		}

		const storedFilter = parseStoredRule(permissionRow.permissions);
		const userFilter = moveEmailRules(storedFilter);
		const grantFilter = moveEmailRules(storedFilter, toNestedAddressRule);

		if (permissionRow.action === 'read'
			&& JSON.stringify(userFilter) !== JSON.stringify(storedFilter)) {
			await knex('directus_permissions')
				.update({ permissions: JSON.stringify(userFilter) })
				.where('id', permissionRow.id);
		}

		const addedGrants = columnMapping.grants
			.map((columnGrant) => {
				return {
					...columnGrant,
					permissions: JSON.stringify(grantFilter
						? { user: grantFilter }
						: {}),
				};
			})
			.filter((addedGrant) => {
				const grantKey = JSON.stringify([permissionRow.policy, addedGrant]);
				const isNewGrant = !insertedGrantKeys.has(grantKey);

				insertedGrantKeys.add(grantKey);

				return isNewGrant;
			});

		if (addedGrants.length === 0) {
			continue;
		}

		await knex('directus_permissions').insert(
			addedGrants.map((addedGrant) => {
				return {
					policy: permissionRow.policy,
					action: 'read',
					...addedGrant,
				};
			}),
		);
	}
}

type ColumnMapping = {
	userFields: string[];
	grants: { collection: string; fields: string }[];
};

/**
 * 109 B, for a users read reading the dropped columns `readColumns`:
 * - `email`: `emails` and `contact_email`; the addresses
 * - `external_identifier`: `identities`; an identity's kind and value
 * - `provider`: `identities`; an identity's kind
 * - `email` and `external_identifier`: `primary_identifier` too
 */
function mapReadColumns(readColumns: string[]): ColumnMapping {
	const readsEmail = readColumns.includes('email');
	const readsIdentifier = readColumns.includes('external_identifier');
	const readsIdentities = readsIdentifier || readColumns.includes('provider');

	const userFields: string[] = [];
	const grants: ColumnMapping['grants'] = [];

	if (readsEmail) {
		userFields.push('emails', 'contact_email');

		grants.push({
			collection: EMAILS_TABLE,
			fields: 'id,address,contact,date_created',
		});
	}

	if (readsIdentities) {
		userFields.push('identities');

		grants.push({
			collection: IDENTITIES_TABLE,
			fields: readsIdentifier
				? 'id,kind,value,date_created'
				: 'id,kind,date_created',
		});
	}

	if (readsEmail && readsIdentifier) {
		userFields.push('primary_identifier');
	}

	return { userFields, grants };
}

/** A users create or update writing `email` writes `emails` instead */
function mapWriteColumns(writtenColumns: string[]): ColumnMapping {
	return {
		userFields: writtenColumns.includes('email')
			? ['emails']
			: [],
		grants: [],
	};
}

function parseStoredRule(storedRule: PermissionRow['permissions']): unknown {
	return typeof storedRule === 'string'
		? JSON.parse(storedRule)
		: storedRule;
}

type AddressRule = { _some: { address: unknown } } | { address: unknown };

function toUserAddressRule(emailRule: unknown): AddressRule {
	return { _some: { address: emailRule } };
}

/** 308 A: a filter refuses `_some` below the top level, as under `user` */
function toNestedAddressRule(emailRule: unknown): AddressRule {
	return { address: emailRule };
}

/** 86 C': `{"email":R}` becomes `{"emails":{"_some":{"address":R}}}` */
function moveEmailRules(
	ruleNode: unknown,
	toAddressRule: (emailRule: unknown) => AddressRule = toUserAddressRule,
): unknown {
	if (Array.isArray(ruleNode)) {
		return ruleNode.map((childRule) => {
			return moveEmailRules(childRule, toAddressRule);
		});
	}

	if (ruleNode === null || typeof ruleNode !== 'object') {
		return ruleNode;
	}

	return Object.fromEntries(
		Object.entries(ruleNode).map(([ruleKey, ruleValue]) => {
			if (ruleKey === 'email') {
				return ['emails', toAddressRule(ruleValue)];
			}

			return [ruleKey, ruleKey === '_and' || ruleKey === '_or'
				? moveEmailRules(ruleValue, toAddressRule)
				: ruleValue];
		}),
	);
}

/**
 * 86 C': a users create validating `email` would test a field no payload
 * holds any more; whoever wrote the rule drops it.
 */
function refuseUserCreateEmailRules(userPermissions: PermissionRow[]): void {
	const permissionIds = userPermissions
		.filter((permissionRow) => {
			const storedRules = [
				parseStoredRule(permissionRow.permissions),
				parseStoredRule(permissionRow.validation),
			];

			return permissionRow.action === 'create'
				&& storedRules.some((storedRule) => {
					return JSON.stringify(moveEmailRules(storedRule))
						!== JSON.stringify(storedRule);
				});
		})
		.map((permissionRow) => permissionRow.id);

	if (permissionIds.length > 0) {
		throw new Error(
			`The permissions ${JSON.stringify(permissionIds)} validate "email" on`
			+ ` a directus_users create, which emails replace: drop the rule,`
			+ ` then migrate.`,
		);
	}
}

const CURRENT_USER_EMAIL_RULE = { _eq: '$CURRENT_USER.email' };
const CURRENT_USER_EMAILS_RULE = { _in: '$CURRENT_USER.emails.address' };
const CURRENT_USER_EMAIL = '$CURRENT_USER.email';
const CURRENT_USER_CONTACT_EMAIL = '$CURRENT_USER.contact_email';

type RuleRow = {
	id: number;
	permissions: string | Record<string, unknown> | null;
	validation: string | Record<string, unknown> | null;
	presets: string | Record<string, unknown> | null;
};

/**
 * 78 D: `$CURRENT_USER.email` reads a dropped column; a rule comparing to it
 * compares to the user's addresses instead. 330 B: a preset writing it writes
 * the contact address.
 */
async function rewriteCurrentUserEmailRules(knex: Knex): Promise<void> {
	const ruleRows: RuleRow[] = await knex
		.select('id', 'permissions', 'validation', 'presets')
		.from('directus_permissions');

	for (const ruleRow of ruleRows) {
		const rewrittenRules: Partial<Record<keyof RuleRow, string>> = {};

		for (const ruleColumn of ['permissions', 'validation', 'presets'] as const) {
			const parsedRule = parseStoredRule(ruleRow[ruleColumn]);

			const rewrittenRule = JSON.stringify(ruleColumn === 'presets'
				? rewriteEmailPreset(parsedRule)
				: rewriteEmailRule(parsedRule));

			if (rewrittenRule !== JSON.stringify(parsedRule)) {
				rewrittenRules[ruleColumn] = rewrittenRule;
			}
		}

		if (Object.keys(rewrittenRules).length > 0) {
			await knex('directus_permissions').update(rewrittenRules)
				.where('id', ruleRow.id);
		}
	}
}

type FieldRow = {
	id: number;
	collection: string;
	field: string;
	validation: string | Record<string, unknown>;
};

/**
 * 331 A: a field validation on `$CURRENT_USER.email` is checked on every write
 * of its collection, an admin's too: moved like a permission's.
 */
async function rewriteFieldValidations(
	knex: Knex,
	rewriteRule: (ruleNode: unknown) => unknown,
): Promise<void> {
	const fieldRows: Pick<FieldRow, 'id' | 'validation'>[] = await knex
		.select('id', 'validation')
		.from('directus_fields')
		.whereNotNull('validation');

	for (const fieldRow of fieldRows) {
		const storedRule = parseStoredRule(fieldRow.validation);
		const rewrittenRule = JSON.stringify(rewriteRule(storedRule));

		if (rewrittenRule !== JSON.stringify(storedRule)) {
			await knex('directus_fields').update({ validation: rewrittenRule })
				.where('id', fieldRow.id);
		}
	}
}

function rewriteEmailRule(ruleNode: unknown): unknown {
	if (Array.isArray(ruleNode)) {
		return ruleNode.map(rewriteEmailRule);
	}

	if (ruleNode === null || typeof ruleNode !== 'object') {
		return ruleNode;
	}

	if (JSON.stringify(ruleNode) === JSON.stringify(CURRENT_USER_EMAIL_RULE)) {
		return CURRENT_USER_EMAILS_RULE;
	}

	return Object.fromEntries(
		Object.entries(ruleNode).map(([ruleKey, ruleValue]) => {
			return [ruleKey, rewriteEmailRule(ruleValue)];
		}),
	);
}

/** `{"contact":"$CURRENT_USER.email"}` reads `$CURRENT_USER.contact_email` */
function rewriteEmailPreset(presetNode: unknown): unknown {
	return replacePresetValue(
		presetNode,
		CURRENT_USER_EMAIL,
		CURRENT_USER_CONTACT_EMAIL,
	);
}

function replacePresetValue(
	presetNode: unknown,
	replacedValue: string,
	newValue: string,
): unknown {
	if (Array.isArray(presetNode)) {
		return presetNode.map((childNode) => {
			return replacePresetValue(childNode, replacedValue, newValue);
		});
	}

	if (presetNode === null || typeof presetNode !== 'object') {
		return presetNode === replacedValue
			? newValue
			: presetNode;
	}

	return Object.fromEntries(
		Object.entries(presetNode).map(([presetKey, presetValue]) => {
			return [
				presetKey,
				replacePresetValue(presetValue, replacedValue, newValue),
			];
		}),
	);
}

type RelationRow = {
	many_collection: string;
	many_field: string;
	one_collection: string | null;
	one_field: string | null;
};

/**
 * 315 A: a rule naming a dropped column after this migration moved those it
 * knows would fail every request it filters; whoever wrote it rewrites it.
 * 330 B: so does a preset writing one, or reading one but `email`.
 * 331 A: so does a field validation, on every write of its collection.
 */
async function refuseDroppedColumnRules(knex: Knex): Promise<void> {
	const ruleRows: (RuleRow & Pick<PermissionRow, 'action'> & {
		collection: string;
	})[] = await knex
		.select(
			'id',
			'collection',
			'action',
			'permissions',
			'validation',
			'presets',
		)
		.from('directus_permissions')
		.orderBy('id');

	const storedRelations: RelationRow[] = await knex
		.select('many_collection', 'many_field', 'one_collection', 'one_field')
		.from('directus_relations');

	const relationRows = [...systemRelationRows, ...storedRelations];

	const permissionIds = ruleRows
		.filter((ruleRow) => {
			const storedFilter = parseStoredRule(ruleRow.permissions);

			const migratedRules = [
				rewriteEmailRule(
					ruleRow.collection === 'directus_users' && ruleRow.action === 'read'
						? moveEmailRules(storedFilter)
						: storedFilter,
				),
				rewriteEmailRule(parseStoredRule(ruleRow.validation)),
				rewriteEmailPreset(parseStoredRule(ruleRow.presets)),
			];

			return namesDroppedColumn(migratedRules, ruleRow.collection, relationRows);
		})
		.map((ruleRow) => ruleRow.id);

	if (permissionIds.length > 0) {
		throw new Error(
			`The permissions ${JSON.stringify(permissionIds)} name a column of`
			+ ` directus_users the emails and identities replace: rewrite them,`
			+ ` then migrate.`,
		);
	}

	const fieldRows: Omit<FieldRow, 'id'>[] = await knex
		.select('collection', 'field', 'validation')
		.from('directus_fields')
		.whereNotNull('validation')
		.orderBy(['collection', 'field']);

	const validatedFields = fieldRows
		.filter(({ collection, validation }) => {
			return namesDroppedColumn(
				rewriteEmailRule(parseStoredRule(validation)),
				collection,
				relationRows,
			);
		})
		.map(({ collection, field }) => `${collection}.${field}`);

	if (validatedFields.length > 0) {
		throw new Error(
			`The validations of ${JSON.stringify(validatedFields)} name a column of`
			+ ` directus_users the emails and identities replace: rewrite them,`
			+ ` then migrate.`,
		);
	}
}

const DYNAMIC_VARIABLE_COLLECTIONS: Record<string, string> = {
	$CURRENT_USER: 'directus_users',
	$CURRENT_ROLE: 'directus_roles',
	$CURRENT_ROLES: 'directus_roles',
	$CURRENT_POLICIES: 'directus_policies',
};

/**
 * Whether a rule on `collection` reads a dropped users column, through any
 * relation: `{"author":{"email":R}}`, or `"$CURRENT_USER.email"` as a value.
 */
function namesDroppedColumn(
	ruleNode: unknown,
	collection: string | null,
	relationRows: RelationRow[],
): boolean {
	if (typeof ruleNode === 'string') {
		const [variableName, ...fieldPath] = ruleNode.split('.');
		const variableCollection = DYNAMIC_VARIABLE_COLLECTIONS[variableName!];

		return variableCollection !== undefined && namesDroppedColumn(
			fieldPath.reduceRight<unknown>((nestedRule, fieldName) => {
				return { [fieldName]: nestedRule };
			}, null),
			variableCollection,
			relationRows,
		);
	}

	if (Array.isArray(ruleNode)) {
		return ruleNode.some((childRule) => {
			return namesDroppedColumn(childRule, collection, relationRows);
		});
	}

	if (ruleNode === null || typeof ruleNode !== 'object') {
		return false;
	}

	return Object.entries(ruleNode).some(([ruleKey, ruleValue]) => {
		// `count(auth_data)` reads the column as `auth_data` does
		const ruledField = /^\w+\((\w+)\)$/.exec(ruleKey)?.[1] ?? ruleKey;

		if (
			collection === 'directus_users'
			&& DROPPED_USER_COLUMNS.includes(ruledField)
		) {
			return true;
		}

		const ruledCollection = ruleKey.startsWith('_')
			? collection
			: findRelatedCollection(collection, ruleKey, relationRows);

		return namesDroppedColumn(ruleValue, ruledCollection, relationRows);
	});
}

/** The collection a rule key leads to, null for a column */
// eslint-disable-next-line local/no-single-caller-function -- names the lookup
function findRelatedCollection(
	collection: string | null,
	ruleKey: string,
	relationRows: RelationRow[],
): string | null {
	// `$FOLLOW(article, author)`, or `item:article` on an any-to-one field
	const namedCollection = /^\$FOLLOW\(\s*([^,\s]+)|:(.+)$/.exec(ruleKey);

	if (namedCollection) {
		return namedCollection[1] ?? namedCollection[2] ?? null;
	}

	for (const relationRow of relationRows) {
		if (
			relationRow.many_collection === collection
			&& relationRow.many_field === ruleKey
		) {
			return relationRow.one_collection;
		}

		if (
			relationRow.one_collection === collection
			&& relationRow.one_field === ruleKey
		) {
			return relationRow.many_collection;
		}
	}

	return null;
}

// 103 A: no column, computed from the rows this migration creates
const computedUserFields = ['contact_email', 'primary_identifier'];

async function revertPermissionFields(knex: Knex): Promise<void> {
	// 8 A: a users read listing `identities` read `provider`, and
	// `external_identifier` when its policy's identities grant reads `value`
	const identityGrants: Pick<PermissionRow, 'policy' | 'fields'>[] = await knex
		.select('policy', 'fields')
		.from('directus_permissions')
		.where('collection', IDENTITIES_TABLE)
		.andWhere('action', 'read');

	const valueReadingPolicies = new Set(identityGrants
		.filter((identityGrant) => {
			return (identityGrant.fields ?? '').split(',').includes('value');
		})
		.map((identityGrant) => identityGrant.policy));

	const identityReadingPolicies = new Set(identityGrants.map((identityGrant) => {
		return identityGrant.policy;
	}));

	await knex('directus_permissions').delete()
		.whereIn('collection', [EMAILS_TABLE, IDENTITIES_TABLE]);

	const permissionRows: (PermissionRow & Pick<RuleRow, 'presets'> & {
		collection: string;
	})[] = await knex
		.select(
			'id',
			'policy',
			'collection',
			'action',
			'fields',
			'permissions',
			'validation',
			'presets',
		)
		.from('directus_permissions');

	for (const permissionRow of permissionRows) {
		const revertedColumns: Record<string, string> = {};
		const isUsersRow = permissionRow.collection === 'directus_users';
		const permissionFields = (permissionRow.fields ?? '').split(',');

		const namesNewField = permissionFields.some((permissionField) => {
			return permissionField === 'emails'
				|| permissionField === 'identities'
				|| computedUserFields.includes(permissionField);
		});

		if (isUsersRow && namesNewField) {
			revertedColumns['fields'] = permissionFields
				.flatMap((permissionField) => {
					// up() grants no write of provider nor external_identifier
					if (
						permissionField === 'identities'
						&& permissionRow.action !== 'read'
					) {
						return [];
					}

					if (permissionField === 'identities') {
						return [
							...identityReadingPolicies.has(permissionRow.policy)
								? ['provider']
								: [],
							...valueReadingPolicies.has(permissionRow.policy)
								? ['external_identifier']
								: [],
						];
					}

					if (computedUserFields.includes(permissionField)) {
						return [];
					}

					return permissionField === 'emails'
						? ['email']
						: [permissionField];
				})
				.join(',');
		}

		for (const ruleColumn of ['permissions', 'validation'] as const) {
			const storedRule = parseStoredRule(permissionRow[ruleColumn]);
			const restoredEmailRule = restoreEmailRule(storedRule);

			const revertedRule = isUsersRow
				? moveAddressRules(restoredEmailRule)
				: restoredEmailRule;

			if (JSON.stringify(revertedRule) !== JSON.stringify(storedRule)) {
				revertedColumns[ruleColumn] = JSON.stringify(revertedRule);
			}
		}

		const storedPreset = parseStoredRule(permissionRow.presets);

		const revertedPreset = replacePresetValue(
			storedPreset,
			CURRENT_USER_CONTACT_EMAIL,
			CURRENT_USER_EMAIL,
		);

		if (JSON.stringify(revertedPreset) !== JSON.stringify(storedPreset)) {
			revertedColumns['presets'] = JSON.stringify(revertedPreset);
		}

		if (Object.keys(revertedColumns).length > 0) {
			await knex('directus_permissions').update(revertedColumns)
				.where('id', permissionRow.id);
		}
	}
}

/** 8 A: `$CURRENT_USER.emails.address` compares to `$CURRENT_USER.email` again */
// eslint-disable-next-line local/no-single-caller-function -- recursive walk
function restoreEmailRule(ruleNode: unknown): unknown {
	if (Array.isArray(ruleNode)) {
		return ruleNode.map(restoreEmailRule);
	}

	if (ruleNode === null || typeof ruleNode !== 'object') {
		return ruleNode;
	}

	if (JSON.stringify(ruleNode) === JSON.stringify(CURRENT_USER_EMAILS_RULE)) {
		return CURRENT_USER_EMAIL_RULE;
	}

	return Object.fromEntries(
		Object.entries(ruleNode).map(([ruleKey, ruleValue]) => {
			return [ruleKey, restoreEmailRule(ruleValue)];
		}),
	);
}

/** 8 A: `{"emails":{"_some":{"address":R}}}` becomes `{"email":R}` again */
// eslint-disable-next-line local/no-single-caller-function -- recursive walk
function moveAddressRules(ruleNode: unknown): unknown {
	if (Array.isArray(ruleNode)) {
		return ruleNode.map(moveAddressRules);
	}

	if (ruleNode === null || typeof ruleNode !== 'object') {
		return ruleNode;
	}

	return Object.fromEntries(
		Object.entries(ruleNode).map(([ruleKey, ruleValue]) => {
			const addressRule = (ruleValue as { _some?: { address?: unknown } })
				?._some
				?.address;

			if (ruleKey === 'emails' && addressRule !== undefined) {
				return ['email', addressRule];
			}

			return [ruleKey, ruleKey === '_and' || ruleKey === '_or'
				? moveAddressRules(ruleValue)
				: ruleValue];
		}),
	);
}

/**
 * The providers whose users log in with a password: upstream's `default`, and
 * every provider configured with the `password` protocol, or upstream's `local`
 * as an instance not yet configured for this build names it, whatever its name.
 * Upstream's key `AUTH_<P>_DRIVER` counts too: bootstrap and `database
 * migrate:latest` run this migration before the boot refuses that key.
 */
function listPasswordProviders(): string[] {
	const env = useEnv();

	const configuredProviders = listAuthProviderNames()
		.filter((providerName) => {
			const envPrefix = `AUTH_${providerName.toUpperCase()}`;

			return [`${envPrefix}_PROTOCOL`, `${envPrefix}_DRIVER`]
				.some((protocolKey) => {
					return PASSWORD_PROTOCOLS.includes(
						String(env[protocolKey as keyof typeof env]),
					);
				});
		});

	return [UPSTREAM_DEFAULT_PROVIDER, ...configuredProviders];
}

function toAccountRows(
	legacyRows: LegacyUserRow[],
	passwordProviders: string[],
): { emailRows: EmailRow[]; identityRows: IdentityRow[] } {
	const emailRows: EmailRow[] = [];
	const identityRows: IdentityRow[] = [];
	const migratedAt = new Date(Date.now());

	for (const legacyRow of legacyRows) {
		// Point 1: unverified, SSO addresses too: upstream kept the ones their
		// provider never proved. The next login proving one verifies it
		const emailRow = legacyRow.email
			? {
				id: randomUUID(),
				user: legacyRow.id,
				address: legacyRow.email,
				contact: true,
				date_created: migratedAt,
			}
			: null;

		if (emailRow) {
			emailRows.push(emailRow);
		}

		const ssoProvider = legacyRow.provider
			&& !passwordProviders.includes(legacyRow.provider)
			? legacyRow.provider
			: null;

		// An SSO user created before its provider sent an identifier logs in
		// by its email
		const ssoValue = legacyRow.external_identifier ?? legacyRow.email;

		if (ssoProvider && ssoValue) {
			identityRows.push({
				id: randomUUID(),
				user: legacyRow.id,
				kind: ssoProvider,
				value: ssoValue,
				// Point 1: an identity pointing at it would verify the address
				email: null,
				date_created: migratedAt,
				auth_data: legacyRow.auth_data ?? null,
			});
		}
	}

	return { emailRows, identityRows };
}

function refuseUsersWithoutLogin(
	legacyRows: LegacyUserRow[],
	emailRows: EmailRow[],
	identityRows: IdentityRow[],
): void {
	const usersWithLogin = new Set(
		[...emailRows, ...identityRows].map((accountRow) => accountRow.user),
	);

	const userIds = legacyRows
		.map((legacyRow) => legacyRow.id)
		.filter((userId) => !usersWithLogin.has(userId));

	if (userIds.length > 0) {
		throw new Error(
			`The users ${JSON.stringify(userIds)} hold no email, and no external`
			+ ` identifier of an SSO provider: give each one, then run the`
			+ ` migrations again.`,
		);
	}
}

/**
 * 84 A: a password user's external_identifier and auth_data have no identity
 * to move to, unlike an SSO user's.
 */
function refuseDroppedPasswordUserData(
	legacyRows: LegacyUserRow[],
	passwordProviders: string[],
): void {
	const userIds = legacyRows
		.filter((legacyRow) => {
			const logsInByPassword = !legacyRow.provider
				|| passwordProviders.includes(legacyRow.provider);

			return logsInByPassword
				&& (legacyRow.external_identifier !== null
					|| legacyRow.auth_data !== null);
		})
		.map((legacyRow) => legacyRow.id);

	if (userIds.length > 0) {
		throw new Error(
			`The password users ${JSON.stringify(userIds)} hold an`
			+ ` external_identifier or auth_data this migration drops: clear`
			+ ` them, then migrate.`,
		);
	}
}

function refuseDuplicates(
	heldRows: { user: string; heldKey: string[] }[],
): void {
	const usersByHeldKey = new Map<string, string[]>();

	for (const { user, heldKey } of heldRows) {
		const storedKey = JSON.stringify(heldKey.map((heldPart, position) => {
			return position === 0
				? heldPart
				: heldPart.toLowerCase();
		}));

		usersByHeldKey.set(storedKey, [
			...usersByHeldKey.get(storedKey) ?? [],
			user,
		]);
	}

	const duplicateList = [...usersByHeldKey]
		.filter(([, userIds]) => userIds.length > 1)
		.map(([storedKey, userIds]) => {
			return `${storedKey} (users ${JSON.stringify(userIds)})`;
		});

	if (duplicateList.length > 0) {
		throw new Error(
			`directus_users holds one identity, case aside, on more than one user:`
			+ ` ${duplicateList.join(', ')}. Give each user its own email and`
			+ ` external identifier, then run the migrations again.`,
		);
	}
}

/** A password session, or a share's, names no identity */
async function setSessionIdentities(knex: Knex): Promise<void> {
	const identitySubquery = knex({ identity: IDENTITIES_TABLE })
		.select('identity.id')
		.where('identity.user', knex.ref('directus_sessions.user'))
		.limit(1);

	await knex('directus_sessions')
		.update({ identity: identitySubquery })
		.whereNotNull('user');
}

/**
 * `directus_users` held one email address of 128 characters at most and one
 * SSO identifier, unique over every provider: any other account can't be
 * reverted.
 */
function refuseUnrevertibleUsers(
	emailRows: EmailRow[],
	identityRows: IdentityRow[],
): void {
	refuseSeveralRows(emailRows, 'email addresses');
	refuseSeveralRows(identityRows, 'SSO identities');

	const tooLongUsers = emailRows
		.filter((emailRow) => emailRow.address.length > LEGACY_EMAIL_LENGTH)
		.map((emailRow) => emailRow.user);

	if (tooLongUsers.length > 0) {
		throw new Error(
			`The users ${JSON.stringify(tooLongUsers)} hold an address over`
			+ ` ${LEGACY_EMAIL_LENGTH} characters: shorten it, then revert.`,
		);
	}

	const usersByIdentifier = new Map<string, string[]>();

	for (const identityRow of identityRows) {
		usersByIdentifier.set(identityRow.value, [
			...usersByIdentifier.get(identityRow.value) ?? [],
			identityRow.user,
		]);
	}

	const identifierSharingUsers = [...usersByIdentifier.values()]
		.find((userIds) => userIds.length > 1);

	if (identifierSharingUsers) {
		throw new Error(
			`The users ${JSON.stringify(identifierSharingUsers)} hold the same SSO`
			+ ' identifier: remove one of these identities, then revert.',
		);
	}
}

function refuseSeveralRows(
	accountRows: { user: string }[],
	rowsLabel: string,
): void {
	const totalByUser = new Map<string, number>();

	for (const { user } of accountRows) {
		totalByUser.set(user, (totalByUser.get(user) ?? 0) + 1);
	}

	const severalRows = [...totalByUser].find(([, total]) => total > 1);

	if (severalRows) {
		const [userId, total] = severalRows;

		throw new Error(
			`The user ${JSON.stringify(userId)} holds ${total} ${rowsLabel}: keep`
			+ ` one, then revert`,
		);
	}
}

function toLegacyRows(
	emailRows: EmailRow[],
	identityRows: IdentityRow[],
): Map<string, Partial<LegacyUserRow>> {
	const legacyByUser = new Map<string, Partial<LegacyUserRow>>();

	for (const emailRow of emailRows) {
		legacyByUser.set(emailRow.user, { email: emailRow.address });
	}

	for (const identityRow of identityRows) {
		legacyByUser.set(identityRow.user, {
			...legacyByUser.get(identityRow.user),
			provider: identityRow.kind,
			external_identifier: identityRow.value,
			auth_data: identityRow.auth_data,
		});
	}

	return legacyByUser;
}
