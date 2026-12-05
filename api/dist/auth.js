import { describeUnverifiableEmail } from "./auth/utils/verified-email.js";
import { findAuthProtocol, registerAuthProtocol } from "./auth/protocol-registry.js";
import { getConfigFromEnv } from "./utils/get-config-from-env.js";
import { useLogger } from "./logger/index.js";
import { listAuthProviderNames } from "./utils/list-auth-provider-names.js";
import database_default from "./database/index.js";
import { getSchema } from "./utils/get-schema.js";
import { PasswordAuthProtocol, createPasswordAuthRouter } from "./auth/protocols/password.js";
import { InvalidAuthProviderConfigError } from "@directus/errors";

//#region src/auth.ts
registerAuthProtocol("password", {
	protocolClass: PasswordAuthProtocol,
	createRouter: (providerName, flowPurpose) => {
		return flowPurpose === "login" ? createPasswordAuthRouter(providerName) : void 0;
	}
});
const providers = /* @__PURE__ */ new Map();
function getAuthProvider(provider) {
	const logger = useLogger();
	if (!providers.has(provider)) {
		logger.error("Auth provider not configured");
		throw new InvalidAuthProviderConfigError({ provider });
	}
	return providers.get(provider);
}
function findAuthProvider(provider) {
	return providers.get(provider);
}
/**
* The name of the provider that logs in with identities of that kind: the
* first password provider registered for `email`, the SSO provider of that
* name else, undefined when no provider is registered for it.
*/
function findProviderNameByKind(identityKind) {
	for (const [providerName, provider] of providers) if (provider.identityKind === identityKind) return providerName;
}
async function registerAuthProviders() {
	const logger = useLogger();
	const options = {
		knex: database_default(),
		schema: await getSchema()
	};
	listAuthProviderNames().forEach((name) => {
		const { protocol,...config } = getConfigFromEnv(`AUTH_${name.toUpperCase()}_`);
		const unverifiableEmail = describeUnverifiableEmail(name, {
			protocol,
			...config
		});
		if (unverifiableEmail !== null) {
			logger.error(unverifiableEmail);
			process.exit(1);
		}
		const protocolConfig = findAuthProtocol(protocol);
		if (protocolConfig === void 0) throw new Error(`Provider ${JSON.stringify(name)} logs in with the protocol ${JSON.stringify(protocol)}, which no protocol is: validateAuthProtocolsEnv refuses it first.`);
		providers.set(name, new protocolConfig.protocolClass(options, {
			provider: name,
			...config
		}));
	});
}

//#endregion
export { findAuthProvider, findProviderNameByKind, getAuthProvider, registerAuthProviders };