//#region src/auth/provider-presets.ts
/**
* The presets an `AUTH_<P>_PRESET` names (rule 7 A), registered by the
* extension bundles that bring them.
*/
const presetsByName = /* @__PURE__ */ new Map();
/** Registers a preset, and returns the function unregistering it */
function registerAuthProviderPreset(presetName, presetVars) {
	if (presetsByName.has(presetName)) throw new Error(`The preset ${JSON.stringify(presetName)} is already registered.`);
	presetsByName.set(presetName, presetVars);
	return () => {
		presetsByName.delete(presetName);
	};
}
function findAuthProviderPreset(presetName) {
	return presetsByName.get(presetName);
}
function listAuthProviderPresetNames() {
	return [...presetsByName.keys()];
}

//#endregion
export { findAuthProviderPreset, listAuthProviderPresetNames, registerAuthProviderPreset };