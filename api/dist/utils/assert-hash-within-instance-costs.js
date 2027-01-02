import { getHashOptions } from "./generate-hash.js";
import { InvalidPayloadError } from "@directus/errors";

//#region src/utils/assert-hash-within-instance-costs.ts
const COST_PARAMETERS = [
	{
		phcKey: "t",
		optionKey: "timeCost",
		envName: "HASH_TIME_COST"
	},
	{
		phcKey: "p",
		optionKey: "parallelism",
		envName: "HASH_PARALLELISM"
	},
	{
		phcKey: "m",
		optionKey: "memoryCost",
		envName: "HASH_MEMORY_COST"
	}
];
/**
* Refuses a caller's hash whose argon2 parameters ask more time, threads or
* memory than a hash of this instance: argon2.verify spends whatever the hash
* asks. A hash it cannot read is left to argon2.verify, which refuses it.
* Its output and salt lengths are bounded by the request body size only.
*/
function assertHashWithinInstanceCosts(callerHash) {
	if (typeof callerHash !== "string") return;
	const askedPairs = callerHash.split("$").slice(2).flatMap((hashSection) => {
		return hashSection.split(",").map((parameterPair) => {
			return parameterPair.split("=");
		});
	});
	const hashOptions = getHashOptions();
	for (const { phcKey, optionKey, envName } of COST_PARAMETERS) {
		const instanceValue = Number(hashOptions[optionKey]);
		for (const [parameterKey, parameterValue] of askedPairs) {
			const askedValue = Number(parameterValue) >>> 0;
			if (parameterKey === phcKey && askedValue > instanceValue) throw new InvalidPayloadError({ reason: `"hash" asks ${phcKey}=${JSON.stringify(askedValue)}, above this instance's ${envName} ${JSON.stringify(instanceValue)}` });
		}
	}
}

//#endregion
export { assertHashWithinInstanceCosts };