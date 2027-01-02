import { refuseInvalidExtensionEnvVars } from "./refuse-invalid-extension-env-vars.js";

//#region src/scalabus/define-entry.ts
const BUNDLE_ENTRIES_FORMAT = "scalabus/1";
const MIGRATION_PHASES = ["before-schema", "after-schema"];
const MIGRATION_NAME_PATTERN = /^\d{8}[A-Z]-[a-z0-9]+(?:-[a-z0-9]+)*$/;
function defineHook(name, config) {
	return {
		type: "hook",
		name,
		config
	};
}
function defineEndpoint(name, config) {
	return {
		type: "endpoint",
		name,
		config
	};
}
function defineOperationApi(name, config) {
	return {
		type: "operation",
		name,
		config
	};
}
function defineMigration(name, config) {
	if (!MIGRATION_NAME_PATTERN.test(name)) throw new Error(`Migration entry ${JSON.stringify(name)} must be named "<date><letter>-<slug>", like "20260212A-add-orders"`);
	const phase = config.phase ?? "before-schema";
	if (!MIGRATION_PHASES.includes(phase)) throw new Error(`Migration entry ${JSON.stringify(name)} declares an unknown phase ${JSON.stringify(phase)}; expected "before-schema" or "after-schema"`);
	return {
		type: "migration",
		name,
		config: {
			...config,
			phase
		}
	};
}
/**
* A preset `AUTH_<P>_PRESET` names: the variables it sets, each after the
* `AUTH_<P>_` prefix, where the env leaves them unset.
*/
function defineAuthProviderPreset(name, presetVars) {
	if (typeof presetVars !== "object" || presetVars === null) throw new Error(`Auth provider preset entry ${JSON.stringify(name)} sets its variables in ${JSON.stringify(presetVars)}, not an object`);
	for (const [presetVarSuffix, presetValue] of Object.entries(presetVars)) if (![
		"string",
		"number",
		"boolean"
	].includes(typeof presetValue)) throw new Error(`Auth provider preset entry ${JSON.stringify(name)} sets ${JSON.stringify(presetVarSuffix)} to ${JSON.stringify(presetValue)}, which is not a string, a number or a boolean`);
	return {
		type: "auth-provider-preset",
		name,
		config: presetVars
	};
}
/**
* A protocol `AUTH_<P>_PROTOCOL` names (point 50 A): its factory gets the
* extension context, with core's protocol kit as `auth`.
*/
function defineAuthProtocol(name, protocolFactory) {
	if (typeof protocolFactory !== "function") throw new Error(`Auth protocol entry ${JSON.stringify(name)} gives ${JSON.stringify(typeof protocolFactory)} instead of a factory`);
	return {
		type: "auth-protocol",
		name,
		config: protocolFactory
	};
}
function defineInterface(name, config) {
	return {
		type: "interface",
		name,
		config
	};
}
function defineDisplay(name, config) {
	return {
		type: "display",
		name,
		config
	};
}
function defineLayout(name, config) {
	return {
		type: "layout",
		name,
		config
	};
}
function defineModule(name, config) {
	return {
		type: "module",
		name,
		config
	};
}
function definePanel(name, config) {
	return {
		type: "panel",
		name,
		config
	};
}
function defineTheme(name, config) {
	return {
		type: "theme",
		name,
		config
	};
}
function defineOperationApp(name, config) {
	return {
		type: "operation",
		name,
		config
	};
}
function refuseRepeatedNames(entries) {
	const seenNames = /* @__PURE__ */ new Set();
	for (const { name } of entries) {
		if (seenNames.has(name)) throw new Error(`Bundle entries repeat the name ${JSON.stringify(name)}`);
		seenNames.add(name);
	}
}
/**
* The api entries of a bundle. Given `{ env, entries }`, every entry that
* declares no variables of its own declares `env`'s, so the API checks them
* once for the bundle.
*/
function defineBundleApi(bundleApi) {
	if (Array.isArray(bundleApi)) {
		refuseRepeatedNames(bundleApi);
		return {
			format: BUNDLE_ENTRIES_FORMAT,
			entries: bundleApi
		};
	}
	refuseRepeatedNames(bundleApi.entries);
	refuseInvalidExtensionEnvVars(bundleApi.env);
	const bundleEnv = {
		prefix: bundleApi.env.prefix,
		vars: bundleApi.env.vars
	};
	return {
		format: BUNDLE_ENTRIES_FORMAT,
		entries: bundleApi.entries.map((entry) => {
			return {
				...entry,
				env: entry.env ?? bundleEnv
			};
		})
	};
}
function defineBundleApp(entries) {
	refuseRepeatedNames(entries);
	return {
		format: BUNDLE_ENTRIES_FORMAT,
		entries
	};
}

//#endregion
export { BUNDLE_ENTRIES_FORMAT, MIGRATION_PHASES, defineAuthProtocol, defineAuthProviderPreset, defineBundleApi, defineBundleApp, defineDisplay, defineEndpoint, defineHook, defineInterface, defineLayout, defineMigration, defineModule, defineOperationApi, defineOperationApp, definePanel, defineTheme };