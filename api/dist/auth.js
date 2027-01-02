import { authProviders, findProviderNameByKind } from "./auth/auth-providers.js";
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
function getAuthProvider(provider) {
	const logger = useLogger();
	if (!authProviders.has(provider)) {
		logger.error("Auth provider not configured");
		throw new InvalidAuthProviderConfigError({ provider });
	}
	return authProviders.get(provider);
}
function findAuthProvider(provider) {
	return authProviders.get(provider);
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
		authProviders.set(name, new protocolConfig.protocolClass(options, {
			provider: name,
			...config
		}));
	});
}

//#endregion
export { findAuthProvider, findProviderNameByKind, getAuthProvider, registerAuthProviders };