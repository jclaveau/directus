import { CORE_ENV_VAR_PREFIXES, castEnvVarValue, checkDeclaredEnvVarValue, getDefaultType, isCoreEnvVarName, readEnvVarFile } from "@directus/env";

//#region src/extensions/lib/apply-extension-env-vars.ts
/** A default as compared and printed: a RegExp as written, else as JSON. */
function writeEnvVarDefault(envVarDefault) {
	return envVarDefault instanceof RegExp ? String(envVarDefault) : JSON.stringify(envVarDefault);
}
/**
* Check the variables `extensionName` declares and cast them into `liveEnv` as
* declared, from the values they were set to or from their defaults. Throws,
* naming the variable and the extension, on a value that does not fit, on a
* name core declares, on a name under a core prefix its own prefix is not
* under, on a name without a default left unset, and on a name another
* extension, or another entry of this one, declares as another type, with
* another default, or with a default only one of the two gives; nothing is
* written then. A `default: undefined` is no default. Left unset, a name only
* one of two entries defaults also gets an "is not set" line, and a name only
* one of two extensions defaults gets one when the one without the default
* loads last, so the lines then depend on the load order.
*/
function applyExtensionEnvVars({ extensionName, extensionEnvVars, envVarDeclarers, rawEnvVarValues, liveEnv }) {
	const quotedExtension = JSON.stringify(extensionName);
	const declarationRefusals = [];
	const declaredValues = {};
	const entryDeclarers = /* @__PURE__ */ new Map();
	for (const { entryName, prefix, vars } of extensionEnvVars) {
		if (CORE_ENV_VAR_PREFIXES.some((corePrefix) => corePrefix === prefix)) declarationRefusals.push(`Extension ${quotedExtension} declares the prefix ${JSON.stringify(prefix)}, which is core's.`);
		for (const [envVarName, envVarDeclaration] of Object.entries(vars)) {
			const quotedName = JSON.stringify(envVarName);
			const otherDeclarer = envVarDeclarers.get(envVarName);
			const matchedCorePrefix = CORE_ENV_VAR_PREFIXES.find((corePrefix) => {
				return envVarName.startsWith(corePrefix) && !prefix.startsWith(corePrefix);
			});
			if (isCoreEnvVarName(envVarName)) declarationRefusals.push(`Extension ${quotedExtension} declares ${quotedName}, which core declares.`);
			else if (matchedCorePrefix !== void 0) declarationRefusals.push(`Env variable ${quotedName} is under the core prefix ${JSON.stringify(matchedCorePrefix)}; name its prefix under it.`);
			else if (otherDeclarer !== void 0 && otherDeclarer.extensionName !== extensionName && otherDeclarer.envVarDeclaration.type !== envVarDeclaration.type) declarationRefusals.push(`Extension ${quotedExtension} declares ${quotedName} ${JSON.stringify(envVarDeclaration.type)}, which extension ${JSON.stringify(otherDeclarer.extensionName)} declares ${JSON.stringify(otherDeclarer.envVarDeclaration.type)}.`);
			else if (otherDeclarer !== void 0 && otherDeclarer.extensionName !== extensionName && envVarDeclaration.default !== void 0 && otherDeclarer.envVarDeclaration.default !== void 0 && writeEnvVarDefault(envVarDeclaration.default) !== writeEnvVarDefault(otherDeclarer.envVarDeclaration.default)) declarationRefusals.push(`Extension ${quotedExtension} declares ${quotedName} default ${writeEnvVarDefault(envVarDeclaration.default)}, which extension ${JSON.stringify(otherDeclarer.extensionName)} declares ${writeEnvVarDefault(otherDeclarer.envVarDeclaration.default)}.`);
			else if (otherDeclarer !== void 0 && otherDeclarer.extensionName !== extensionName && envVarDeclaration.default === void 0 !== (otherDeclarer.envVarDeclaration.default === void 0)) {
				const ownDeclarer = {
					extensionName,
					envVarDeclaration
				};
				const [defaultDeclarer, noDefaultDeclarer] = envVarDeclaration.default !== void 0 ? [ownDeclarer, otherDeclarer] : [otherDeclarer, ownDeclarer];
				const declaredDefault = defaultDeclarer.envVarDeclaration.default;
				declarationRefusals.push(`Extension ${JSON.stringify(defaultDeclarer.extensionName)} declares ${quotedName} default ${writeEnvVarDefault(declaredDefault)}, which extension ${JSON.stringify(noDefaultDeclarer.extensionName)} declares without one.`);
			}
			const otherEntryDeclarer = entryDeclarers.get(envVarName);
			if (otherEntryDeclarer !== void 0 && otherEntryDeclarer.envVarDeclaration.type !== envVarDeclaration.type) declarationRefusals.push(`Extension ${quotedExtension} declares ${quotedName} ${JSON.stringify(envVarDeclaration.type)} in entry ${JSON.stringify(entryName)}, which its entry ${JSON.stringify(otherEntryDeclarer.entryName)} declares ${JSON.stringify(otherEntryDeclarer.envVarDeclaration.type)}.`);
			else if (otherEntryDeclarer !== void 0 && envVarDeclaration.default !== void 0 && otherEntryDeclarer.envVarDeclaration.default !== void 0 && writeEnvVarDefault(envVarDeclaration.default) !== writeEnvVarDefault(otherEntryDeclarer.envVarDeclaration.default)) {
				const otherEntryDefault = otherEntryDeclarer.envVarDeclaration.default;
				declarationRefusals.push(`Extension ${quotedExtension} declares ${quotedName} default ${writeEnvVarDefault(envVarDeclaration.default)} in entry ${JSON.stringify(entryName)}, which its entry ${JSON.stringify(otherEntryDeclarer.entryName)} declares ${writeEnvVarDefault(otherEntryDefault)}.`);
			} else if (otherEntryDeclarer !== void 0 && envVarDeclaration.default === void 0 !== (otherEntryDeclarer.envVarDeclaration.default === void 0)) {
				const ownEntryDeclarer = {
					entryName,
					envVarDeclaration
				};
				const [defaultEntryDeclarer, noDefaultEntryDeclarer] = envVarDeclaration.default !== void 0 ? [ownEntryDeclarer, otherEntryDeclarer] : [otherEntryDeclarer, ownEntryDeclarer];
				const entryDefault = defaultEntryDeclarer.envVarDeclaration.default;
				declarationRefusals.push(`Extension ${quotedExtension} declares ${quotedName} default ${writeEnvVarDefault(entryDefault)} in entry ${JSON.stringify(defaultEntryDeclarer.entryName)}, which its entry ${JSON.stringify(noDefaultEntryDeclarer.entryName)} declares without one.`);
			}
			entryDeclarers.set(envVarName, {
				entryName,
				envVarDeclaration
			});
			const fileEnvVarName = `${envVarName}_FILE`;
			const fileEnvVarValue = rawEnvVarValues[fileEnvVarName];
			let declaredValue;
			if (fileEnvVarName in rawEnvVarValues && envVarName in rawEnvVarValues) {
				declarationRefusals.push(`Extension ${quotedExtension}: ${quotedName} and ${JSON.stringify(fileEnvVarName)} are both set. Set only one.`);
				continue;
			}
			if (fileEnvVarName in rawEnvVarValues && typeof fileEnvVarValue !== "string") {
				declarationRefusals.push(`Extension ${quotedExtension}: ${JSON.stringify(fileEnvVarName)} is ${JSON.stringify(fileEnvVarValue)}, which is not a file path.`);
				continue;
			}
			try {
				if (typeof fileEnvVarValue === "string") declaredValue = readEnvVarFile(fileEnvVarName, fileEnvVarValue, envVarDeclaration.type);
				else declaredValue = envVarName in rawEnvVarValues ? rawEnvVarValues[envVarName] : envVarDeclaration.default;
			} catch (fileReadError) {
				declarationRefusals.push(`Extension ${quotedExtension}: ${fileReadError.message}`);
				continue;
			}
			if (declaredValue === void 0) {
				declarationRefusals.push(`Extension ${quotedExtension}: ${quotedName} is not set.`);
				continue;
			}
			const valueRefusal = checkDeclaredEnvVarValue(envVarName, declaredValue, envVarDeclaration);
			if (valueRefusal !== null) declarationRefusals.push(`Extension ${quotedExtension}: ${valueRefusal}`);
			else declaredValues[envVarName] = castEnvVarValue(declaredValue, envVarDeclaration.type);
		}
	}
	if (declarationRefusals.length > 0) throw new Error(declarationRefusals.join("\n"));
	for (const { vars } of extensionEnvVars) for (const [envVarName, envVarDeclaration] of Object.entries(vars)) envVarDeclarers.set(envVarName, {
		extensionName,
		envVarDeclaration
	});
	Object.assign(liveEnv, declaredValues);
}
/**
* Give each variable the extensions declared back the value core cast it to,
* so `liveEnv` reads as a boot without them: core's guess at the value it was set
* to, or nothing when it was not set. A name core declares is never one, since
* `applyExtensionEnvVars` refuses it.
*/
function restoreCoreEnvVars({ envVarDeclarers, rawEnvVarValues, liveEnv }) {
	for (const declaredName of envVarDeclarers.keys()) if (declaredName in rawEnvVarValues) liveEnv[declaredName] = castEnvVarValue(rawEnvVarValues[declaredName], getDefaultType(declaredName));
	else Reflect.deleteProperty(liveEnv, declaredName);
}
/**
* The variables set under a core prefix or one an extension declares, that
* neither core nor any extension declares: most likely typos.
*/
function findUndeclaredEnvVars({ rawEnvVarNames, envVarDeclarers, extensionPrefixes }) {
	const declaredPrefixes = [...CORE_ENV_VAR_PREFIXES, ...extensionPrefixes];
	return rawEnvVarNames.filter((envVarName) => {
		return declaredPrefixes.some((prefix) => envVarName.startsWith(prefix)) && !isCoreEnvVarName(envVarName) && !envVarDeclarers.has(envVarName) && !(envVarName.endsWith("_FILE") && envVarDeclarers.has(envVarName.slice(0, -5)));
	});
}

//#endregion
export { applyExtensionEnvVars, findUndeclaredEnvVars, restoreCoreEnvVars };