import {
	castEnvVarValue,
	checkDeclaredEnvVarValue,
	CORE_ENV_VAR_PREFIXES,
	type EnvVarDeclaration,
	getDefaultType,
	isCoreEnvVarName,
	readEnvVarFile,
} from '@directus/env';
import type { ExtensionEnvVars } from '@directus/extensions/scalabus';

/** Which extension declared each variable, and as what. */
export type ExtensionEnvVarDeclarers = Map<
	string,
	{ extensionName: string; envVarDeclaration: EnvVarDeclaration }
>;

/** A default as a refusal line writes it: a RegExp as written, else as JSON. */
function quoteEnvVarDefault(envVarDefault: unknown): string {
	return envVarDefault instanceof RegExp
		? String(envVarDefault)
		: JSON.stringify(envVarDefault);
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
export function applyExtensionEnvVars({
	extensionName,
	extensionEnvVars,
	envVarDeclarers,
	rawEnvVarValues,
	liveEnv,
}: {
	extensionName: string;
	extensionEnvVars: (ExtensionEnvVars & { entryName: string })[];
	envVarDeclarers: ExtensionEnvVarDeclarers;
	rawEnvVarValues: Record<string, unknown>;
	liveEnv: Record<string, unknown>;
}): void {
	const quotedExtension = JSON.stringify(extensionName);
	const declarationRefusals: string[] = [];
	const declaredValues: Record<string, unknown> = {};

	const entryDeclarers = new Map<
		string,
		{ entryName: string; envVarDeclaration: EnvVarDeclaration }
	>();

	for (const { entryName, prefix, vars } of extensionEnvVars) {
		if (CORE_ENV_VAR_PREFIXES.some((corePrefix) => corePrefix === prefix)) {
			declarationRefusals.push(
				`Extension ${quotedExtension} declares the prefix`
					+ ` ${JSON.stringify(prefix)}, which is core's.`,
			);
		}

		for (const [envVarName, envVarDeclaration] of Object.entries(vars)) {
			const quotedName = JSON.stringify(envVarName);
			const otherDeclarer = envVarDeclarers.get(envVarName);

			const matchedCorePrefix = CORE_ENV_VAR_PREFIXES.find((corePrefix) => {
				return envVarName.startsWith(corePrefix)
					&& !prefix.startsWith(corePrefix);
			});

			if (isCoreEnvVarName(envVarName)) {
				declarationRefusals.push(
					`Extension ${quotedExtension} declares ${quotedName},`
						+ ' which core declares.',
				);
			}
			else if (matchedCorePrefix !== undefined) {
				declarationRefusals.push(
					`Env variable ${quotedName} is under the core prefix`
						+ ` ${JSON.stringify(matchedCorePrefix)};`
						+ ' name its prefix under it.',
				);
			}
			else if (
				otherDeclarer !== undefined
				&& otherDeclarer.extensionName !== extensionName
				&& otherDeclarer.envVarDeclaration.type !== envVarDeclaration.type
			) {
				declarationRefusals.push(
					`Extension ${quotedExtension} declares ${quotedName}`
						+ ` ${JSON.stringify(envVarDeclaration.type)}, which extension`
						+ ` ${JSON.stringify(otherDeclarer.extensionName)} declares`
						+ ` ${JSON.stringify(otherDeclarer.envVarDeclaration.type)}.`,
				);
			}
			else if (
				otherDeclarer !== undefined
				&& otherDeclarer.extensionName !== extensionName
				&& envVarDeclaration.default !== undefined
				&& otherDeclarer.envVarDeclaration.default !== undefined
				&& quoteEnvVarDefault(envVarDeclaration.default)
				!== quoteEnvVarDefault(otherDeclarer.envVarDeclaration.default)
			) {
				declarationRefusals.push(
					`Extension ${quotedExtension} declares ${quotedName}`
						+ ` default ${quoteEnvVarDefault(envVarDeclaration.default)},`
						+ ' which extension'
						+ ` ${JSON.stringify(otherDeclarer.extensionName)} declares`
						+ ` ${quoteEnvVarDefault(otherDeclarer.envVarDeclaration.default)}.`,
				);
			}
			else if (
				otherDeclarer !== undefined
				&& otherDeclarer.extensionName !== extensionName
				&& (envVarDeclaration.default === undefined)
				!== (otherDeclarer.envVarDeclaration.default === undefined)
			) {
				const ownDeclarer = { extensionName, envVarDeclaration };

				// Named in the same order whichever extension loads first
				const [defaultDeclarer, noDefaultDeclarer]
					= envVarDeclaration.default !== undefined
						? [ownDeclarer, otherDeclarer]
						: [otherDeclarer, ownDeclarer];

				const declaredDefault = defaultDeclarer.envVarDeclaration.default;

				declarationRefusals.push(
					`Extension ${JSON.stringify(defaultDeclarer.extensionName)}`
						+ ` declares ${quotedName}`
						+ ` default ${quoteEnvVarDefault(declaredDefault)},`
						+ ' which extension'
						+ ` ${JSON.stringify(noDefaultDeclarer.extensionName)}`
						+ ' declares without one.',
				);
			}

			const otherEntryDeclarer = entryDeclarers.get(envVarName);

			if (
				otherEntryDeclarer !== undefined
				&& otherEntryDeclarer.envVarDeclaration.type !== envVarDeclaration.type
			) {
				declarationRefusals.push(
					`Extension ${quotedExtension} declares ${quotedName}`
						+ ` ${JSON.stringify(envVarDeclaration.type)}`
						+ ` in entry ${JSON.stringify(entryName)},`
						+ ' which its entry'
						+ ` ${JSON.stringify(otherEntryDeclarer.entryName)} declares`
						+ ` ${JSON.stringify(otherEntryDeclarer.envVarDeclaration.type)}.`,
				);
			}
			else if (
				otherEntryDeclarer !== undefined
				&& envVarDeclaration.default !== undefined
				&& otherEntryDeclarer.envVarDeclaration.default !== undefined
				&& quoteEnvVarDefault(envVarDeclaration.default)
				!== quoteEnvVarDefault(otherEntryDeclarer.envVarDeclaration.default)
			) {
				const otherEntryDefault = otherEntryDeclarer.envVarDeclaration.default;

				declarationRefusals.push(
					`Extension ${quotedExtension} declares ${quotedName}`
						+ ` default ${quoteEnvVarDefault(envVarDeclaration.default)}`
						+ ` in entry ${JSON.stringify(entryName)},`
						+ ' which its entry'
						+ ` ${JSON.stringify(otherEntryDeclarer.entryName)} declares`
						+ ` ${quoteEnvVarDefault(otherEntryDefault)}.`,
				);
			}
			else if (
				otherEntryDeclarer !== undefined
				&& (envVarDeclaration.default === undefined)
				!== (otherEntryDeclarer.envVarDeclaration.default === undefined)
			) {
				const ownEntryDeclarer = { entryName, envVarDeclaration };

				// Named in the same order whichever entry comes first
				const [defaultEntryDeclarer, noDefaultEntryDeclarer]
					= envVarDeclaration.default !== undefined
						? [ownEntryDeclarer, otherEntryDeclarer]
						: [otherEntryDeclarer, ownEntryDeclarer];

				const entryDefault = defaultEntryDeclarer.envVarDeclaration.default;

				declarationRefusals.push(
					`Extension ${quotedExtension} declares ${quotedName}`
						+ ` default ${quoteEnvVarDefault(entryDefault)}`
						+ ` in entry ${JSON.stringify(defaultEntryDeclarer.entryName)},`
						+ ' which its entry'
						+ ` ${JSON.stringify(noDefaultEntryDeclarer.entryName)}`
						+ ' declares without one.',
				);
			}

			entryDeclarers.set(envVarName, { entryName, envVarDeclaration });

			const fileEnvVarName = `${envVarName}_FILE`;
			const fileEnvVarValue = rawEnvVarValues[fileEnvVarName];
			let declaredValue: unknown;

			if (
				fileEnvVarName in rawEnvVarValues
				&& envVarName in rawEnvVarValues
			) {
				declarationRefusals.push(
					`Extension ${quotedExtension}: ${quotedName}`
						+ ` and ${JSON.stringify(fileEnvVarName)}`
						+ ' are both set. Set only one.',
				);

				continue;
			}

			if (
				fileEnvVarName in rawEnvVarValues
				&& typeof fileEnvVarValue !== 'string'
			) {
				declarationRefusals.push(
					`Extension ${quotedExtension}: ${JSON.stringify(fileEnvVarName)}`
						+ ` is ${JSON.stringify(fileEnvVarValue)},`
						+ ' which is not a file path.',
				);

				continue;
			}

			try {
				if (typeof fileEnvVarValue === 'string') {
					declaredValue = readEnvVarFile(
						fileEnvVarName,
						fileEnvVarValue,
						envVarDeclaration.type,
					);
				}
				else {
					declaredValue = envVarName in rawEnvVarValues
						? rawEnvVarValues[envVarName]
						: envVarDeclaration.default;
				}
			}
			catch (fileReadError) {
				// readEnvVarFile throws only the Error naming the path
				declarationRefusals.push(
					`Extension ${quotedExtension}: ${(fileReadError as Error).message}`,
				);

				continue;
			}

			if (declaredValue === undefined) {
				declarationRefusals.push(
					`Extension ${quotedExtension}: ${quotedName} is not set.`,
				);

				continue;
			}

			const valueRefusal = checkDeclaredEnvVarValue(
				envVarName,
				declaredValue,
				envVarDeclaration,
			);

			if (valueRefusal !== null) {
				declarationRefusals.push(`Extension ${quotedExtension}: ${valueRefusal}`);
			}
			else {
				declaredValues[envVarName] = castEnvVarValue(
					declaredValue,
					envVarDeclaration.type,
				);
			}
		}
	}

	if (declarationRefusals.length > 0) {
		throw new Error(declarationRefusals.join('\n'));
	}

	for (const { vars } of extensionEnvVars) {
		for (const [envVarName, envVarDeclaration] of Object.entries(vars)) {
			envVarDeclarers.set(envVarName, { extensionName, envVarDeclaration });
		}
	}

	Object.assign(liveEnv, declaredValues);
}

/**
 * Give each variable the extensions declared back the value core cast it to,
 * so `liveEnv` reads as a boot without them: core's guess at the value it was set
 * to, or nothing when it was not set. A name core declares is never one, since
 * `applyExtensionEnvVars` refuses it.
 */
export function restoreCoreEnvVars({
	envVarDeclarers,
	rawEnvVarValues,
	liveEnv,
}: {
	envVarDeclarers: ExtensionEnvVarDeclarers;
	rawEnvVarValues: Record<string, unknown>;
	liveEnv: Record<string, unknown>;
}): void {
	for (const declaredName of envVarDeclarers.keys()) {
		if (declaredName in rawEnvVarValues) {
			liveEnv[declaredName] = castEnvVarValue(
				rawEnvVarValues[declaredName],
				getDefaultType(declaredName),
			);
		}
		else {
			Reflect.deleteProperty(liveEnv, declaredName);
		}
	}
}

/**
 * The variables set under a core prefix or one an extension declares, that
 * neither core nor any extension declares: most likely typos.
 */
export function findUndeclaredEnvVars({
	rawEnvVarNames,
	envVarDeclarers,
	extensionPrefixes,
}: {
	rawEnvVarNames: string[];
	envVarDeclarers: ExtensionEnvVarDeclarers;
	extensionPrefixes: Iterable<string>;
}): string[] {
	const declaredPrefixes = [...CORE_ENV_VAR_PREFIXES, ...extensionPrefixes];

	return rawEnvVarNames.filter((envVarName) => {
		return declaredPrefixes.some((prefix) => envVarName.startsWith(prefix))
			&& !isCoreEnvVarName(envVarName)
			&& !envVarDeclarers.has(envVarName)
			&& !(envVarName.endsWith('_FILE')
				&& envVarDeclarers.has(envVarName.slice(0, -'_FILE'.length)));
	});
}
