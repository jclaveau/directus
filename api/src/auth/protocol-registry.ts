import type { AuthProtocolConfig } from '@directus/extensions/scalabus';

export type { AuthProtocolClass } from '@directus/extensions/scalabus';

/**
 * The protocols an `AUTH_<P>_PROTOCOL` names, by name: core registers
 * password, an `auth-protocol` entry any other (point 50 A), the boot refuses
 * a name none registered (rule 30 A). Kept free of runtime imports, as
 * validate-env reads it.
 */
const protocolConfigs = new Map<string, AuthProtocolConfig>();

/** @returns the unregister of the protocol, for its extension's unload */
export function registerAuthProtocol(
	protocolName: string,
	protocolConfig: AuthProtocolConfig,
): () => void {
	if (protocolConfigs.has(protocolName)) {
		throw new Error(
			`The protocol ${JSON.stringify(protocolName)} is already registered.`,
		);
	}

	protocolConfigs.set(protocolName, protocolConfig);

	return () => {
		protocolConfigs.delete(protocolName);
	};
}

export function findAuthProtocol(
	protocolName: string,
): AuthProtocolConfig | undefined {
	return protocolConfigs.get(protocolName);
}

export function listAuthProtocolNames(): string[] {
	return [...protocolConfigs.keys()];
}
