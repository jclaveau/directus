import argon2 from 'argon2';
import { getConfigFromEnv } from './get-config-from-env.js';

// argon2's own defaults, which it does not export: spelled out so a verify can
// be bounded by the costs a hash of this instance really has.
const ARGON2_DEFAULT_COSTS = {
	memoryCost: 65_536,
	timeCost: 3,
	parallelism: 4,
};

export function getHashOptions(): Record<string, any> {
	const argon2HashConfigOptions = getConfigFromEnv('HASH_', { omitPrefix: 'HASH_RAW' }); // Disallow the HASH_RAW option, see https://github.com/directus/directus/discussions/7670#discussioncomment-1255805

	// associatedData, if specified, must be passed as a Buffer to argon2.hash, see https://github.com/ranisalt/node-argon2/wiki/Options#associateddata
	if ('associatedData' in argon2HashConfigOptions)
		argon2HashConfigOptions['associatedData'] = Buffer.from(argon2HashConfigOptions['associatedData']);

	return { ...ARGON2_DEFAULT_COSTS, ...argon2HashConfigOptions };
}

export function generateHash(stringToHash: string): Promise<string> {
	return argon2.hash(stringToHash, getHashOptions());
}
