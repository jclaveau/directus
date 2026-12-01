import type {
	DisplayConfig,
	EndpointConfig,
	HookConfig,
	InterfaceConfig,
	LayoutConfig,
	ModuleConfig,
	OperationApiConfig,
	OperationAppConfig,
	PanelConfig,
	Theme,
} from '@directus/types';
import type { Knex } from 'knex';
import type { AuthProtocolFactory } from './auth-protocol.js';
import type { ExtensionEnvVars } from './define-env.js';
import {
	refuseInvalidExtensionEnvVars,
} from './refuse-invalid-extension-env-vars.js';

export const BUNDLE_ENTRIES_FORMAT = 'scalabus/1';

export const MIGRATION_PHASES = ['before-schema', 'after-schema'] as const;

export type MigrationPhase = (typeof MIGRATION_PHASES)[number];

export type MigrationTransactionScope = 'batch' | 'own' | 'none';

export interface MigrationConfig {
	up: (knex: Knex) => Promise<void>;
	down: (knex: Knex) => Promise<void>;
	transactionScope?: MigrationTransactionScope;
	phase?: MigrationPhase;
}

/** The variables the extension of an api entry declares, if it declares any. */
type DeclaringEntry = { env?: ExtensionEnvVars };

export type HookEntry = DeclaringEntry & {
	type: 'hook';
	name: string;
	config: HookConfig;
};
export type EndpointEntry = DeclaringEntry & {
	type: 'endpoint';
	name: string;
	config: EndpointConfig;
};
export type OperationApiEntry = DeclaringEntry & {
	type: 'operation';
	name: string;
	config: OperationApiConfig;
};
export type MigrationEntry = DeclaringEntry & {
	type: 'migration';
	name: string;
	config: MigrationConfig;
};

/** The variables a preset sets, named after their `AUTH_<P>_` prefix */
export type AuthProviderPresetVars = Record<string, string | number | boolean>;

export type AuthProviderPresetEntry = DeclaringEntry & {
	type: 'auth-provider-preset';
	name: string;
	config: AuthProviderPresetVars;
};

export type AuthProtocolEntry = DeclaringEntry & {
	type: 'auth-protocol';
	name: string;
	config: AuthProtocolFactory;
};

export type InterfaceEntry = {
	type: 'interface';
	name: string;
	config: InterfaceConfig;
};
export type DisplayEntry = { type: 'display'; name: string; config: DisplayConfig };
export type LayoutEntry = { type: 'layout'; name: string; config: LayoutConfig };
export type ModuleEntry = { type: 'module'; name: string; config: ModuleConfig };
export type PanelEntry = { type: 'panel'; name: string; config: PanelConfig };
export type ThemeEntry = { type: 'theme'; name: string; config: Theme };
export type OperationAppEntry = {
	type: 'operation';
	name: string;
	config: OperationAppConfig;
};

export type BundleApiEntry =
	| HookEntry
	| EndpointEntry
	| OperationApiEntry
	| MigrationEntry
	| AuthProviderPresetEntry
	| AuthProtocolEntry;

export type BundleAppEntry =
	| InterfaceEntry
	| DisplayEntry
	| LayoutEntry
	| ModuleEntry
	| PanelEntry
	| ThemeEntry
	| OperationAppEntry;

export interface BundleEntries<Entry extends BundleApiEntry | BundleAppEntry> {
	format: typeof BUNDLE_ENTRIES_FORMAT;
	entries: Entry[];
}

const MIGRATION_NAME_PATTERN = /^\d{8}[A-Z]-[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function defineHook(name: string, config: HookConfig): HookEntry {
	return { type: 'hook', name, config };
}

export function defineEndpoint(
	name: string,
	config: EndpointConfig,
): EndpointEntry {
	return { type: 'endpoint', name, config };
}

export function defineOperationApi<Options = Record<string, unknown>>(
	name: string,
	config: OperationApiConfig<Options>,
): OperationApiEntry {
	return { type: 'operation', name, config: config as OperationApiConfig };
}

export function defineMigration(
	name: string,
	config: MigrationConfig,
): MigrationEntry {
	if (!MIGRATION_NAME_PATTERN.test(name)) {
		throw new Error(
			`Migration entry ${JSON.stringify(name)} must be named `
				+ `"<date><letter>-<slug>",`
				+ ` like "20260212A-add-orders"`,
		);
	}

	const phase = config.phase ?? 'before-schema';

	if (!MIGRATION_PHASES.includes(phase)) {
		throw new Error(
			`Migration entry ${JSON.stringify(name)} declares an unknown phase`
				+ ` ${JSON.stringify(phase)}; expected "before-schema" or "after-schema"`,
		);
	}

	return { type: 'migration', name, config: { ...config, phase } };
}

/**
 * A preset `AUTH_<P>_PRESET` names: the variables it sets, each after the
 * `AUTH_<P>_` prefix, where the env leaves them unset.
 */
export function defineAuthProviderPreset(
	name: string,
	presetVars: AuthProviderPresetVars,
): AuthProviderPresetEntry {
	if (typeof presetVars !== 'object' || presetVars === null) {
		throw new Error(
			`Auth provider preset entry ${JSON.stringify(name)} sets its variables`
				+ ` in ${JSON.stringify(presetVars)}, not an object`,
		);
	}

	for (const [presetVarSuffix, presetValue] of Object.entries(presetVars)) {
		if (!['string', 'number', 'boolean'].includes(typeof presetValue)) {
			throw new Error(
				`Auth provider preset entry ${JSON.stringify(name)} sets`
					+ ` ${JSON.stringify(presetVarSuffix)}`
					+ ` to ${JSON.stringify(presetValue)},`
					+ ' which is not a string, a number or a boolean',
			);
		}
	}

	return { type: 'auth-provider-preset', name, config: presetVars };
}

/**
 * A protocol `AUTH_<P>_PROTOCOL` names (point 50 A): its factory gets the
 * extension context, with core's protocol kit as `auth`.
 */
export function defineAuthProtocol(
	name: string,
	protocolFactory: AuthProtocolFactory,
): AuthProtocolEntry {
	if (typeof protocolFactory !== 'function') {
		throw new Error(
			`Auth protocol entry ${JSON.stringify(name)} gives`
				+ ` ${JSON.stringify(typeof protocolFactory)} instead of a factory`,
		);
	}

	return { type: 'auth-protocol', name, config: protocolFactory };
}

export function defineInterface(
	name: string,
	config: InterfaceConfig,
): InterfaceEntry {
	return { type: 'interface', name, config };
}

export function defineDisplay(
	name: string,
	config: DisplayConfig,
): DisplayEntry {
	return { type: 'display', name, config };
}

export function defineLayout<Options = any, Query = any>(
	name: string,
	config: LayoutConfig<Options, Query>,
): LayoutEntry {
	return { type: 'layout', name, config: config as LayoutConfig };
}

export function defineModule(name: string, config: ModuleConfig): ModuleEntry {
	return { type: 'module', name, config };
}

export function definePanel(name: string, config: PanelConfig): PanelEntry {
	return { type: 'panel', name, config };
}

export function defineTheme(name: string, config: Theme): ThemeEntry {
	return { type: 'theme', name, config };
}

export function defineOperationApp(
	name: string,
	config: OperationAppConfig,
): OperationAppEntry {
	return { type: 'operation', name, config };
}

function refuseRepeatedNames(entries: { name: string }[]): void {
	const seenNames = new Set<string>();

	for (const { name } of entries) {
		if (seenNames.has(name)) {
			throw new Error(`Bundle entries repeat the name ${JSON.stringify(name)}`);
		}

		seenNames.add(name);
	}
}

/**
 * The api entries of a bundle. Given `{ env, entries }`, every entry that
 * declares no variables of its own declares `env`'s, so the API checks them
 * once for the bundle.
 */
export function defineBundleApi(
	bundleApi: BundleApiEntry[] | { env: ExtensionEnvVars; entries: BundleApiEntry[] },
): BundleEntries<BundleApiEntry> {
	if (Array.isArray(bundleApi)) {
		refuseRepeatedNames(bundleApi);

		return { format: BUNDLE_ENTRIES_FORMAT, entries: bundleApi };
	}

	refuseRepeatedNames(bundleApi.entries);
	refuseInvalidExtensionEnvVars(bundleApi.env);

	const bundleEnv: ExtensionEnvVars = {
		prefix: bundleApi.env.prefix,
		vars: bundleApi.env.vars,
	};

	return {
		format: BUNDLE_ENTRIES_FORMAT,
		entries: bundleApi.entries.map((entry) => {
			return { ...entry, env: entry.env ?? bundleEnv };
		}),
	};
}

export function defineBundleApp(
	entries: BundleAppEntry[],
): BundleEntries<BundleAppEntry> {
	refuseRepeatedNames(entries);

	return { format: BUNDLE_ENTRIES_FORMAT, entries };
}
