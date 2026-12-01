import type { AuthProtocolOptions } from '../types/index.js';
import type { AuthProtocol } from './auth.js';

export type AuthProtocolClass = new (
	options: AuthProtocolOptions,
	config: Record<string, any>,
) => AuthProtocol;

/**
 * The protocols an `AUTH_<P>_PROTOCOL` names, by name: `auth.ts` registers
 * core's, the boot refuses any other name (rule 30 A). Kept free of runtime
 * imports, as validate-env reads it before the protocols' modules load.
 */
const protocolClasses = new Map<string, AuthProtocolClass>();

export function registerAuthProtocol(
	protocolName: string,
	protocolClass: AuthProtocolClass,
): void {
	if (protocolClasses.has(protocolName)) {
		throw new Error(
			`The protocol ${JSON.stringify(protocolName)} is already registered.`,
		);
	}

	protocolClasses.set(protocolName, protocolClass);
}

export function findAuthProtocolClass(
	protocolName: string,
): AuthProtocolClass | undefined {
	return protocolClasses.get(protocolName);
}

export function listAuthProtocolNames(): string[] {
	return [...protocolClasses.keys()];
}
