//#region src/auth/protocol-registry.ts
/**
* The protocols an `AUTH_<P>_PROTOCOL` names, by name: core registers
* password, an `auth-protocol` entry any other (point 50 A), the boot refuses
* a name none registered (rule 30 A). Kept free of runtime imports, as
* validate-env reads it.
*/
const protocolConfigs = /* @__PURE__ */ new Map();
/** @returns the unregister of the protocol, for its extension's unload */
function registerAuthProtocol(protocolName, protocolConfig) {
	if (protocolConfigs.has(protocolName)) throw new Error(`The protocol ${JSON.stringify(protocolName)} is already registered.`);
	protocolConfigs.set(protocolName, protocolConfig);
	return () => {
		protocolConfigs.delete(protocolName);
	};
}
function findAuthProtocol(protocolName) {
	return protocolConfigs.get(protocolName);
}
function listAuthProtocolNames() {
	return [...protocolConfigs.keys()];
}

//#endregion
export { findAuthProtocol, listAuthProtocolNames, registerAuthProtocol };