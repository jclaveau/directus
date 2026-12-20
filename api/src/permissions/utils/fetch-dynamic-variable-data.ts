import type { Accountability } from '@directus/types';
import { getSimpleHash } from '@directus/utils';
import { resolvedCacheTtl } from '../../cache-config.js';
import { cacheEnabled } from '../../cache-settings.js';
import { getCache, getCacheValue, setCacheValue } from '../../cache.js';
import {
	readResponseCacheClears,
} from '../../scoped-cache/fill-guard.js';
import type { Context } from '../types.js';
import { getMilliseconds } from '../../utils/get-milliseconds.js';
import { type DynamicVariableContext } from './extract-required-dynamic-variable-context.js';

export interface FetchDynamicVariableContext {
	accountability: Pick<Accountability, 'user' | 'role' | 'roles'>;
	policies: string[];
	dynamicVariableContext: DynamicVariableContext;
}

export async function fetchDynamicVariableData(options: FetchDynamicVariableContext, context: Context) {
	const { UsersService } = await import('../../services/users.js');
	const { RolesService } = await import('../../services/roles.js');
	const { PoliciesService } = await import('../../services/policies.js');

	const contextData: Record<string, any> = {};

	if (options.accountability.user && (options.dynamicVariableContext.$CURRENT_USER?.size ?? 0) > 0) {
		contextData['$CURRENT_USER'] = await fetchContextData(
			'$CURRENT_USER',
			options.dynamicVariableContext,
			{ user: options.accountability.user },
			async (fields) => {
				const usersService = new UsersService(context);

				const userRow = await usersService.readOne(options.accountability.user!, {
					fields: toUserReadFields(fields),
				});

				return withVerifiedAddress(userRow, fields);
			},
		);
	}

	if (options.accountability.role && (options.dynamicVariableContext.$CURRENT_ROLE?.size ?? 0) > 0) {
		contextData['$CURRENT_ROLE'] = await fetchContextData(
			'$CURRENT_ROLE',
			options.dynamicVariableContext,
			{ role: options.accountability.role },
			async (fields) => {
				const rolesService = new RolesService(context);

				return await rolesService.readOne(options.accountability.role!, {
					fields,
				});
			},
		);
	}

	if (
		options.accountability.roles &&
		options.accountability.roles.length > 0 &&
		(options.dynamicVariableContext.$CURRENT_ROLES?.size ?? 0) > 0
	) {
		contextData['$CURRENT_ROLES'] = await fetchContextData(
			'$CURRENT_ROLES',
			options.dynamicVariableContext,
			{ roles: options.accountability.roles },
			async (fields) => {
				const rolesService = new RolesService(context);

				return await rolesService.readMany(options.accountability.roles, {
					fields,
				});
			},
		);
	}

	if (options.policies.length > 0) {
		if ((options.dynamicVariableContext.$CURRENT_POLICIES?.size ?? 0) > 0) {
			// Always add the id field
			options.dynamicVariableContext.$CURRENT_POLICIES.add('id');

			contextData['$CURRENT_POLICIES'] = await fetchContextData(
				'$CURRENT_POLICIES',
				options.dynamicVariableContext,
				{ policies: options.policies },
				async (fields) => {
					const policiesService = new PoliciesService(context);

					return await policiesService.readMany(options.policies, {
						fields,
					});
				},
			);
		} else {
			// Always create entries for the policies with the `id` field present
			contextData['$CURRENT_POLICIES'] = options.policies.map((id) => ({ id }));
		}
	}

	return contextData;
}

/**
 * 94 A: `$CURRENT_USER.emails.verified_address` is no column. It is the
 * address while an identity proves it, else null, so an `_in` filter on it
 * matches only the addresses the user proved.
 */
const VERIFIED_ADDRESS_FIELD = 'emails.verified_address';

function toUserReadFields(fields: string[]): string[] {
	if (!fields.includes(VERIFIED_ADDRESS_FIELD)) {
		return fields;
	}

	const readFields = fields.filter((field) => field !== VERIFIED_ADDRESS_FIELD);

	return [...new Set([...readFields, 'emails.address', 'emails.identities.id'])];
}

function withVerifiedAddress(
	userRow: Record<string, any>,
	fields: string[],
): Record<string, any> {
	const addressRows = userRow['emails'];

	if (!fields.includes(VERIFIED_ADDRESS_FIELD) || !Array.isArray(addressRows)) {
		return userRow;
	}

	// In place: the row carries the read meta the scoped cache tags with
	for (const addressRow of addressRows) {
		const proofRows = addressRow.identities;

		addressRow.verified_address = Array.isArray(proofRows) && proofRows.length > 0
			? (addressRow.address ?? null)
			: null;
	}

	return userRow;
}

async function fetchContextData(
	key: keyof DynamicVariableContext,
	permissionContext: DynamicVariableContext,
	cacheContext: Record<string, any>,
	fetch: (fields: string[]) => Promise<Record<string, any>>,
) {
	// Nothing fills it while serving is off, so what it holds may be stale.
	const cache = cacheEnabled()
		? getCache().cache
		: null;

	const fields = Array.from(permissionContext[key]!);

	const clearsBeforeFetch = cache
		? await readResponseCacheClears()
		: undefined;

	// 311 A: in the key, so no read after a clear finds an entry stored before it
	const contextHash = getSimpleHash(
		JSON.stringify({ ...cacheContext, fields, clears: clearsBeforeFetch }),
	);

	const cacheKey = `filter-context-${key.slice(1)}-${contextHash}`;

	let data = undefined;

	if (cache && clearsBeforeFetch !== undefined) {
		data = await getCacheValue(cache, cacheKey);
	}

	if (!data) {
		data = await fetch(fields);

		// 311 A: a clear during the fetch makes what it read stale, and this entry
		// bears no tag a later purge would find.
		if (
			cache
			&& clearsBeforeFetch !== undefined
			&& await readResponseCacheClears() === clearsBeforeFetch
		) {
			// Pass the live TTL so these entries honour a cache-page override, not the
			// response Keyv's boot-time default (the one other response-cache write that
			// would otherwise ignore the override).
			const ttl = getMilliseconds(resolvedCacheTtl());
			await setCacheValue(cache, cacheKey, data, ttl);

			// A clear between the compare above and the store left this entry behind.
			if (await readResponseCacheClears() !== clearsBeforeFetch) { // bb-unit-only: a clear between two awaits
				await cache.delete(cacheKey);
			}
		}
	}

	return data;
}
