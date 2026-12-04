import { useEnv } from '@directus/env';
import { randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
import { listAuthProviderNames } from '../../utils/list-auth-provider-names.js';
import { getDatabaseClient } from '../index.js';

const IDENTITIES_TABLE = 'directus_user_identities';
const UNIQUE_INDEX_NAME = 'directus_user_identities_kind_value_unique';
const PRIMARY_INDEX_NAME = 'directus_user_identities_user_primary_unique';
const EMAIL_INDEX_NAME = 'directus_user_identities_email';
const CONFLICTS_VIEW = 'directus_user_identity_conflicts';
const UPSTREAM_DEFAULT_PROVIDER = 'default';
const EMAIL_KIND = 'email';
const PASSWORD_PROTOCOLS = ['password', 'local'];
const INSERT_CHUNK_SIZE = 1000;
const LEGACY_EMAIL_LENGTH = 128;

const DROPPED_USER_COLUMNS = ['email', 'external_identifier', 'provider'];

// The order a grant lists its identity columns in
const IDENTITY_GRANT_FIELDS = [
	'id',
	'kind',
	'value',
	'email',
	'primary',
	'date_created',
];

// 105: the columns ordering a user's identities, which the computed fields
// read
const IDENTITY_BASE_FIELDS = ['id', 'kind', 'primary', 'date_created'];

type LegacyUserRow = {
	id: string;
	email: string | null;
	provider: string | null;
	external_identifier: string | null;
	auth_data: unknown;
};

type IdentityRow = {
	id: string;
	user: string;
	kind: string;
	value: string;
	verified: boolean;
	primary: boolean;
	date_created: Date;
	date_verified: Date | null;
	email: string | null;
	auth_data: unknown;
};

/**
 * Several identities per account: each email address and each SSO
 * identifier is a row of `directus_user_identities`, the row flagged `primary`
 * is the one shown first, and a session names the identity that opened it: a
 * session naming none, a share's or one of a user without an identity, is
 * dropped.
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

	const identityRows = toIdentityRows(legacyRows, passwordProviders);

	refuseUsersWithoutIdentity(legacyRows, identityRows);
	refuseDuplicateIdentities(identityRows);

	const userPermissions: PermissionRow[] = await knex
		.select('id', 'policy', 'action', 'permissions', 'validation', 'fields')
		.from('directus_permissions')
		.where('collection', 'directus_users');

	refuseUserCreateEmailRules(userPermissions);

	await knex.schema.createTable(IDENTITIES_TABLE, (table) => {
		table.uuid('id').primary()
			.notNullable();

		table.uuid('user')
			.notNullable()
			.references('id')
			.inTable('directus_users')
			.onDelete('CASCADE');

		table.string('kind', 128).notNullable();
		table.string('value', 255).notNullable();

		table.boolean('verified').notNullable()
			.defaultTo(false);

		table.boolean('primary').notNullable()
			.defaultTo(false);

		table.timestamp('date_created', { useTz: true })
			.notNullable()
			.defaultTo(knex.fn.now());

		// 91 A': who verified an identity, null for the api's own flows
		table.timestamp('date_verified', { useTz: true });

		table.uuid('user_verified')
			.references('id')
			.inTable('directus_users')
			.onDelete('SET NULL');

		table.string('email', 255);
		table.json('auth_data');
		table.jsonb('user_info');
		table.text('scope');
	});

	// TODO(#610): MariaDB has no expression index: this throws there, and its
	// DDL commits on its own, so the table it leaves fails the next run's create.
	// A generated lower(value) column is needed
	await knex.raw(
		`CREATE UNIQUE INDEX ?? ON ?? (??, lower(??))`,
		[UNIQUE_INDEX_NAME, IDENTITIES_TABLE, 'kind', 'value'],
	);

	// TODO(#610): MariaDB has no partial index
	await knex.raw(
		`CREATE UNIQUE INDEX ?? ON ?? (??) WHERE ??`,
		[PRIMARY_INDEX_NAME, IDENTITIES_TABLE, 'user', 'primary'],
	);

	await knex.schema.alterTable('directus_sessions', (table) => {
		table.uuid('identity')
			.references('id')
			.inTable(IDENTITIES_TABLE)
			.onDelete('CASCADE');
	});

	for (let start = 0; start < identityRows.length; start += INSERT_CHUNK_SIZE) {
		await knex(IDENTITIES_TABLE)
			.insert(identityRows.slice(start, start + INSERT_CHUNK_SIZE));
	}

	await setSessionIdentities(knex, passwordProviders);

	// A share session, or one of a user left without an identity, names none
	await knex('directus_sessions').delete()
		.whereNull('identity');

	await knex.schema.alterTable('directus_sessions', (table) => {
		table.dropNullable('identity');
	});

	await migratePermissionFields(knex, userPermissions);
	await rewriteCurrentUserEmailRules(knex);

	await knex.schema.alterTable('directus_users', (table) => {
		table.dropColumn('email');
		table.dropColumn('provider');
		table.dropColumn('external_identifier');
		table.dropColumn('auth_data');
	});

	await createConflictsView(knex);
}

export async function down(knex: Knex): Promise<void> {
	const identityRows: IdentityRow[] = await knex(IDENTITIES_TABLE)
		.select('*')
		.orderBy('user');

	const legacyByUser = toLegacyRows(identityRows);

	await refuseUnrevertibleUsers(knex, legacyByUser);
	await dropConflictsView(knex);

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
	await knex.schema.dropTable(IDENTITIES_TABLE);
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
 * `identities` alias instead. 86 C': a read rule on `email` reads the user's
 * identities' `email` instead. 109 B: each users read permission maps each
 * dropped column it reads on its own, see `mapReadColumns`, its identity
 * grants filtered by its own users rule.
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

		if (permissionRow.action === 'read'
			&& JSON.stringify(userFilter) !== JSON.stringify(storedFilter)) {
			await knex('directus_permissions')
				.update({ permissions: JSON.stringify(userFilter) })
				.where('id', permissionRow.id);
		}

		const identityGrants = toIdentityGrants(
			columnMapping,
			userFilter,
		).filter((identityGrant) => {
			const grantKey = JSON.stringify([permissionRow.policy, identityGrant]);
			const isNewGrant = !insertedGrantKeys.has(grantKey);

			insertedGrantKeys.add(grantKey);

			return isNewGrant;
		});

		if (identityGrants.length === 0) {
			continue;
		}

		await knex('directus_permissions').insert(
			identityGrants.map((identityGrant) => {
				return {
					policy: permissionRow.policy,
					collection: IDENTITIES_TABLE,
					action: 'read',
					...identityGrant,
				};
			}),
		);
	}
}

type ColumnMapping = {
	userFields: string[];
	emailKindFields: string[] | null;
	otherKindFields: string[] | null;
};

/**
 * 109 B, for a users read reading the dropped columns `readColumns`:
 * - `email`: `identities` and `primary_email`; an email identity's value and
 *   email, any other's email
 * - `external_identifier`: `identities`; a non-email identity's value
 * - `provider`: `identities`; any identity's kind
 * - `email` and `external_identifier`: `primary_identifier` too
 */
function mapReadColumns(readColumns: string[]): ColumnMapping {
	if (readColumns.length === 0) {
		return { userFields: [], emailKindFields: null, otherKindFields: null };
	}

	const readsEmail = readColumns.includes('email');
	const readsIdentifier = readColumns.includes('external_identifier');
	const userFields = ['identities'];
	const otherKindFields = [...IDENTITY_BASE_FIELDS];

	let emailKindFields = readColumns.includes('provider')
		? [...IDENTITY_BASE_FIELDS]
		: null;

	if (readsEmail) {
		userFields.push('primary_email');
		emailKindFields = [...IDENTITY_BASE_FIELDS, 'value', 'email'];
		otherKindFields.push('email');
	}

	if (readsIdentifier) {
		otherKindFields.push('value');
	}

	if (readsEmail && readsIdentifier) {
		userFields.push('primary_identifier');
	}

	return { userFields, emailKindFields, otherKindFields };
}

/** A users create or update writing `email` writes `identities` instead */
function mapWriteColumns(writtenColumns: string[]): ColumnMapping {
	return {
		userFields: writtenColumns.includes('email')
			? ['identities']
			: [],
		emailKindFields: null,
		otherKindFields: null,
	};
}

type IdentityGrant = {
	permissions: string;
	fields: string;
};

/**
 * One grant per kind of identity read, or a single one for both when they
 * read the same columns, each filtered by the users rule it comes from.
 */
function toIdentityGrants(
	columnMapping: ColumnMapping,
	userFilter: unknown,
): IdentityGrant[] {
	const toGrant = (
		grantFields: string[],
		kindFilter: Record<string, unknown> | null,
	): IdentityGrant => {
		const grantRules: Record<string, unknown>[] = [];

		if (userFilter) {
			grantRules.push({ user: userFilter });
		}

		if (kindFilter) {
			grantRules.push({ kind: kindFilter });
		}

		return {
			permissions: JSON.stringify(grantRules.length > 1
				? { _and: grantRules }
				: grantRules[0] ?? {}),
			fields: IDENTITY_GRANT_FIELDS.filter((grantField) => {
				return grantFields.includes(grantField);
			}).join(','),
		};
	};

	const { emailKindFields, otherKindFields } = columnMapping;
	const identityGrants: IdentityGrant[] = [];

	if (emailKindFields) {
		identityGrants.push(toGrant(emailKindFields, { _eq: EMAIL_KIND }));
	}

	if (otherKindFields) {
		identityGrants.push(toGrant(otherKindFields, { _neq: EMAIL_KIND }));
	}

	const [emailKindGrant, otherKindGrant] = identityGrants;

	// Both kinds read the same columns: one grant reads every identity
	if (emailKindFields && otherKindGrant
		&& emailKindGrant?.fields === otherKindGrant.fields) {
		return [toGrant(emailKindFields, null)];
	}

	return identityGrants;
}

function parseStoredRule(storedRule: PermissionRow['permissions']): unknown {
	return typeof storedRule === 'string'
		? JSON.parse(storedRule)
		: storedRule;
}

/** 86 C': `{"email":R}` becomes `{"identities":{"_some":{"email":R}}}` */
function moveEmailRules(ruleNode: unknown): unknown {
	if (Array.isArray(ruleNode)) {
		return ruleNode.map(moveEmailRules);
	}

	if (ruleNode === null || typeof ruleNode !== 'object') {
		return ruleNode;
	}

	return Object.fromEntries(
		Object.entries(ruleNode).map(([ruleKey, ruleValue]) => {
			if (ruleKey === 'email') {
				return ['identities', { _some: { email: ruleValue } }];
			}

			return [ruleKey, ruleKey === '_and' || ruleKey === '_or'
				? moveEmailRules(ruleValue)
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
			+ ` a directus_users create, which identities replace: drop the rule,`
			+ ` then migrate.`,
		);
	}
}

const CURRENT_USER_EMAIL_RULE = { _eq: '$CURRENT_USER.email' };
const CURRENT_USER_EMAILS_RULE = { _in: '$CURRENT_USER.identities.email' };

type RuleRow = {
	id: number;
	permissions: string | Record<string, unknown> | null;
	validation: string | Record<string, unknown> | null;
};

/**
 * 78 D: `$CURRENT_USER.email` reads a dropped column; a rule comparing to it
 * compares to the addresses of the user's identities instead.
 */
async function rewriteCurrentUserEmailRules(knex: Knex): Promise<void> {
	const ruleRows: RuleRow[] = await knex
		.select('id', 'permissions', 'validation')
		.from('directus_permissions');

	for (const ruleRow of ruleRows) {
		const rewrittenRules: Partial<Record<keyof RuleRow, string>> = {};

		for (const ruleColumn of ['permissions', 'validation'] as const) {
			const parsedRule = parseStoredRule(ruleRow[ruleColumn]);

			const rewrittenRule = JSON.stringify(rewriteEmailRule(parsedRule));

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

// 103 A: no column, computed from the identities this migration creates
const computedUserFields = ['primary_email', 'primary_identifier'];

async function revertPermissionFields(knex: Knex): Promise<void> {
	await knex('directus_permissions').delete()
		.where('collection', IDENTITIES_TABLE);

	const userPermissions: PermissionRow[] = await knex
		.select('id', 'fields')
		.from('directus_permissions')
		.where('collection', 'directus_users');

	for (const permissionRow of userPermissions) {
		const permissionFields = (permissionRow.fields ?? '').split(',');

		const namesNewField = permissionFields.some((permissionField) => {
			return permissionField === 'identities'
				|| computedUserFields.includes(permissionField);
		});

		if (!namesNewField) {
			continue;
		}

		const revertedFields = permissionFields
			.filter((permissionField) => {
				return !computedUserFields.includes(permissionField);
			})
			.map((permissionField) => {
				return permissionField === 'identities'
					? 'email'
					: permissionField;
			});

		await knex('directus_permissions')
			.update({ fields: revertedFields.join(',') })
			.where('id', permissionRow.id);
	}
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

function toIdentityRows(
	legacyRows: LegacyUserRow[],
	passwordProviders: string[],
): IdentityRow[] {
	const identityRows: IdentityRow[] = [];
	const migratedAt = Date.now();

	for (const legacyRow of legacyRows) {
		const ssoProvider = legacyRow.provider
			&& !passwordProviders.includes(legacyRow.provider)
			? legacyRow.provider
			: null;

		// An SSO user never logged in with a password: its address stays on
		// its SSO row, which down() copies back
		if (legacyRow.email && !ssoProvider) {
			identityRows.push({
				id: randomUUID(),
				user: legacyRow.id,
				kind: EMAIL_KIND,
				value: legacyRow.email,
				verified: false,
				primary: true,
				date_created: new Date(migratedAt),
				date_verified: null,
				email: legacyRow.email,
				auth_data: null,
			});
		}

		// An SSO user created before its provider sent an identifier logs in
		// by its email
		const ssoValue = legacyRow.external_identifier ?? legacyRow.email;

		if (ssoProvider && ssoValue) {
			identityRows.push({
				id: randomUUID(),
				user: legacyRow.id,
				kind: ssoProvider,
				value: ssoValue,
				verified: true,
				primary: true,
				date_created: new Date(migratedAt),
				date_verified: new Date(migratedAt),
				email: legacyRow.email,
				auth_data: legacyRow.auth_data ?? null,
			});
		}
	}

	return identityRows;
}

function refuseUsersWithoutIdentity(
	legacyRows: LegacyUserRow[],
	identityRows: IdentityRow[],
): void {
	const usersWithIdentity = new Set(identityRows.map((row) => row.user));

	const userIds = legacyRows
		.map((legacyRow) => legacyRow.id)
		.filter((userId) => !usersWithIdentity.has(userId));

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

function refuseDuplicateIdentities(identityRows: IdentityRow[]): void {
	const usersByIdentity = new Map<string, string[]>();

	for (const identityRow of identityRows) {
		const identityKey = JSON.stringify([
			identityRow.kind,
			identityRow.value.toLowerCase(),
		]);

		usersByIdentity.set(identityKey, [
			...usersByIdentity.get(identityKey) ?? [],
			identityRow.user,
		]);
	}

	const duplicateList = [...usersByIdentity]
		.filter(([, userIds]) => userIds.length > 1)
		.map(([identityKey, userIds]) => {
			return `${identityKey} (users ${JSON.stringify(userIds)})`;
		});

	if (duplicateList.length > 0) {
		throw new Error(
			`directus_users holds one identity, case aside, on more than one user:`
			+ ` ${duplicateList.join(', ')}. Give each user its own email and`
			+ ` external identifier, then run the migrations again.`,
		);
	}
}

async function setSessionIdentities(
	knex: Knex,
	passwordProviders: string[],
): Promise<void> {
	const providerPlaceholders = passwordProviders.map(() => '?').join(', ');

	const identitySubquery = knex({ identity: IDENTITIES_TABLE })
		.select('identity.id')
		.innerJoin({ owner: 'directus_users' }, 'owner.id', 'identity.user')
		.where('identity.user', knex.ref('directus_sessions.user'))
		.andWhere(
			'identity.kind',
			knex.raw(`CASE WHEN ?? IN (${providerPlaceholders}) THEN ? ELSE ?? END`, [
				'owner.provider',
				...passwordProviders,
				EMAIL_KIND,
				'owner.provider',
			]),
		)
		.limit(1);

	await knex('directus_sessions')
		.update({ identity: identitySubquery })
		.whereNotNull('user');
}

/**
 * `directus_users` held one email address and one SSO identifier, and one
 * unique address of 128 characters at most: any other account can't be
 * reverted.
 */
async function refuseUnrevertibleUsers(
	knex: Knex,
	legacyByUser: Map<string, Partial<LegacyUserRow>>,
): Promise<void> {
	// knex types a `count` row with its count alone
	const countRows = await knex(IDENTITIES_TABLE)
		.select('user')
		.select(knex.raw(`(?? = ?) AS ??`, ['kind', EMAIL_KIND, 'is_email']))
		.count({ total: '*' })
		.groupBy('user', knex.raw(`(?? = ?)`, ['kind', EMAIL_KIND]))
		.havingRaw('COUNT(*) > 1')
		.orderBy('user') as {
			user: string;
			is_email: boolean;
			total: number | string;
		}[];

	const countRow = countRows[0];

	if (countRow) {
		const identityLabel = countRow.is_email
			? 'email identities'
			: 'SSO identities';

		throw new Error(
			`The user ${JSON.stringify(countRow.user)} holds ${Number(countRow.total)}`
			+ ` ${identityLabel}: keep one, then revert`,
		);
	}

	const tooLongUsers = [...legacyByUser]
		.filter(([, legacyRow]) => (legacyRow.email?.length ?? 0) > LEGACY_EMAIL_LENGTH)
		.map(([userId]) => userId);

	if (tooLongUsers.length > 0) {
		throw new Error(
			`The users ${JSON.stringify(tooLongUsers)} hold an address over`
			+ ` ${LEGACY_EMAIL_LENGTH} characters: shorten it, then revert.`,
		);
	}

	// `external_identifier` comes back with a unique index over every provider
	const usersByIdentifier = new Map<string, string[]>();

	for (const [userId, legacyRow] of legacyByUser) {
		if (legacyRow.external_identifier) {
			usersByIdentifier.set(legacyRow.external_identifier, [
				...usersByIdentifier.get(legacyRow.external_identifier) ?? [],
				userId,
			]);
		}
	}

	const identifierSharingUsers = [...usersByIdentifier.values()]
		.find((userIds) => userIds.length > 1);

	if (identifierSharingUsers) {
		throw new Error(
			`The users ${JSON.stringify(identifierSharingUsers)} hold the same SSO`
			+ ' identifier: remove one of these identities, then revert.',
		);
	}

	const usersByAddress = new Map<string, string[]>();

	for (const [userId, legacyRow] of legacyByUser) {
		if (legacyRow.email) {
			const addressKey = legacyRow.email.toLowerCase();

			usersByAddress.set(addressKey, [
				...usersByAddress.get(addressKey) ?? [],
				userId,
			]);
		}
	}

	const sharingUsers = [...usersByAddress.values()]
		.find((userIds) => userIds.length > 1);

	if (sharingUsers) {
		throw new Error(
			`The users ${JSON.stringify(sharingUsers)} hold the same address: give`
			+ ` one of them another address, then revert.`,
		);
	}
}

/**
 * The legacy columns of each user: the email identity's address, else the
 * address its SSO provider sent.
 */
function toLegacyRows(
	identityRows: IdentityRow[],
): Map<string, Partial<LegacyUserRow>> {
	const legacyByUser = new Map<string, Partial<LegacyUserRow>>();

	for (const identityRow of identityRows) {
		const legacyRow = legacyByUser.get(identityRow.user) ?? {};

		if (identityRow.kind === EMAIL_KIND) {
			legacyRow.email = identityRow.value;
		}
		else {
			legacyRow.provider = identityRow.kind;
			legacyRow.external_identifier = identityRow.value;
			legacyRow.auth_data = identityRow.auth_data;
			legacyRow.email = legacyRow.email ?? identityRow.email;
		}

		legacyByUser.set(identityRow.user, legacyRow);
	}

	return legacyByUser;
}

/**
 * The SSO identities whose provider sends an address another account holds:
 * the login passes, the address stays on the SSO row, an operator reconciles.
 */
async function createConflictsView(knex: Knex): Promise<void> {
	// TODO(#610): the view and its index on the other databases
	if (getDatabaseClient(knex) !== 'postgres') {
		return;
	}

	await knex.raw(
		`CREATE INDEX ?? ON ?? ((lower(??)))`,
		[EMAIL_INDEX_NAME, IDENTITIES_TABLE, 'email'],
	);

	// A view takes no bound value: the email kind is written into its SQL
	await knex.raw(
		`CREATE VIEW ?? AS
		SELECT
			sso.id AS identity,
			sso."user" AS "user",
			sso.kind AS kind,
			sso.email AS email,
			held.id AS held_identity,
			held."user" AS held_user
		FROM ?? AS sso
		INNER JOIN ?? AS held
			ON held.kind = '${EMAIL_KIND}'
			AND lower(held.value) = lower(sso.email)
			AND held."user" <> sso."user"
		WHERE sso.kind <> '${EMAIL_KIND}'`,
		[CONFLICTS_VIEW, IDENTITIES_TABLE, IDENTITIES_TABLE],
	);
}

async function dropConflictsView(knex: Knex): Promise<void> {
	if (getDatabaseClient(knex) !== 'postgres') {
		return;
	}

	await knex.raw(`DROP VIEW IF EXISTS ??`, [CONFLICTS_VIEW]);
	await knex.raw(`DROP INDEX IF EXISTS ??`, [EMAIL_INDEX_NAME]);
}
