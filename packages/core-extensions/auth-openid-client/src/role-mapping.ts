import { InvalidProviderError } from '@directus/errors';
import type { ProtocolLogger, ProtocolName } from './to-protocol-error.js';

export type RoleMap = Record<string, string>;

export function readRoleMap(
	providerConfig: Record<string, any>,
	protocolName: ProtocolName,
	logger: ProtocolLogger,
): RoleMap {
	const { provider: providerName, roleMapping } = providerConfig;

	// An AUTH_<P>_ROLE_MAPPING declared without its 'json:' prefix reads as an
	// array, which fails only at login; refuse it at boot instead
	if (roleMapping instanceof Array) {
		logger.error(
			`[${protocolName}:${providerName}] Expected a JSON-Object as role`
				+ ' mapping, got an Array instead. Make sure you declare the variable'
				+ ' with \'json:\' prefix.',
		);

		throw new InvalidProviderError();
	}

	return roleMapping || {};
}

function readGroupNames(groupClaim: unknown): unknown[] {
	if (!groupClaim) {
		return [];
	}

	return typeof groupClaim === 'string'
		? groupClaim.split(',')
		: [groupClaim].flat();
}

/** The role of the first mapped group the person is in, or the default one */
export function readMappedRole(
	providerClaims: Record<string, unknown>,
	providerConfig: Record<string, any>,
	roleMap: RoleMap,
	protocolName: ProtocolName,
	logger: ProtocolLogger,
): string | undefined {
	const groupClaimName: string = providerConfig['groupClaimName'] ?? 'groups';
	const groupNames = readGroupNames(providerClaims[groupClaimName]);
	const mappedGroups = Object.keys(roleMap);

	if (groupNames.length === 0 && mappedGroups.length > 0) {
		logger.debug(
			`[${protocolName}:${providerConfig['provider']}] Configured group claim`
				+ ` with name "${groupClaimName}" does not exist or is empty.`,
		);
	}

	const foundGroup = mappedGroups.find((groupName) => {
		return groupNames.includes(groupName);
	});

	return foundGroup === undefined
		? providerConfig['defaultRoleId']
		: roleMap[foundGroup];
}
