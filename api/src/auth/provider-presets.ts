import type { AuthProviderPresetVars } from '@directus/extensions/scalabus';

/**
 * The presets an `AUTH_<P>_PRESET` names (rule 7 A), registered by the
 * extension bundles that bring them.
 */
const presetsByName = new Map<string, AuthProviderPresetVars>();

/** Registers a preset, and returns the function unregistering it */
export function registerAuthProviderPreset(
	presetName: string,
	presetVars: AuthProviderPresetVars,
): () => void {
	if (presetsByName.has(presetName)) {
		throw new Error(
			`The preset ${JSON.stringify(presetName)} is already registered.`,
		);
	}

	presetsByName.set(presetName, presetVars);

	return () => {
		presetsByName.delete(presetName);
	};
}

export function findAuthProviderPreset(
	presetName: string,
): AuthProviderPresetVars | undefined {
	return presetsByName.get(presetName);
}

export function listAuthProviderPresetNames(): string[] {
	return [...presetsByName.keys()];
}
