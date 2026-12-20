import {
	castEnvVarValue,
	type EnvVarName,
	getDefaultType,
	useEnv,
} from '@directus/env';
import { parse as parseBytesConfiguration } from 'bytes';
import Joi from 'joi';
import { validateHeaderName } from 'node:http';
import { listAuthProtocolNames } from '../auth/protocol-registry.js';
import {
	findAuthProviderPreset,
	listAuthProviderPresetNames,
} from '../auth/provider-presets.js';
import { MAIL_LINK_IDENTITY_KIND } from '../auth/utils/user-identities.js';
import { useLogger } from '../logger/index.js';
import { getMilliseconds } from './get-milliseconds.js';
import { listAuthProviderNames } from './list-auth-provider-names.js';
import {
	allowedOutOfScopeFeatures,
	OUT_OF_SCOPE_FEATURE_ISSUES,
} from './out-of-scope-features.js';
import {
	toMissingPageUrlMessage,
	USER_PAGE_URL_VAR_NAMES,
} from './user-page-url-vars.js';

export function validateEnv(requiredKeys: string[]): void {
	const env = useEnv();
	const logger = useLogger();

	for (const requiredKey of requiredKeys) {
		if (requiredKey in env === false) {
			logger.error(`"${requiredKey}" Environment Variable is missing.`);
			process.exit(1);
		}
	}
}

/**
 * What `toBoolean` reads as a boolean, spelled the ways an environment spells
 * one.
 */
const BOOLEANS = ['true', 'false', '1', '0'];

/**
 * Refuse a duration variable that is not a duration of 0 or more, at boot,
 * before the server listens, so a deployment carrying one fails its healthcheck
 * and the one before keeps the traffic.
 *
 * Read off `useEnv`, so an unset variable takes its default. `ms` reads a value
 * over 100 characters, 401 digits included, as none.
 */
export function validateDurationEnv(keys: EnvVarName[]): void {
	const env = useEnv();
	const logger = useLogger();

	for (const key of keys) {
		const parsedMs = getMilliseconds(env[key]);

		if (parsedMs !== undefined && parsedMs >= 0) {
			continue;
		}

		logger.error(
			`"${key}" Environment Variable is ${JSON.stringify(env[key])}, `
				+ 'which is not a duration of 0 or more.',
		);

		process.exit(1);
	}
}

/**
 * Refuse an `ACCOUNT_ATTEMPTS_WINDOW` under the second a limiter counts in, as 0
 * would never give the attempts back, or over the 24 days a timer of the memory
 * store holds: past them it fires at once, and nothing is counted.
 */
export function validateAttemptsWindowEnv(): void {
	const windowValue = useEnv()['ACCOUNT_ATTEMPTS_WINDOW'];
	const windowMs = getMilliseconds(windowValue, 0);

	if (windowMs >= 1000 && windowMs <= 24 * 24 * 60 * 60 * 1000) {
		return;
	}

	useLogger().error(
		'"ACCOUNT_ATTEMPTS_WINDOW" Environment Variable is '
			+ `${JSON.stringify(windowValue)}, which is not a duration from 1s to 24d.`,
	);

	process.exit(1);
}

/**
 * Refuse a count variable that is not a whole number of 0 or more, at boot like
 * {@link validateDurationEnv}. Read off `useEnv`, so an unset variable takes its
 * default; declared a number, `ten` fails the boot before it gets here.
 */
export function validateCountEnv(keys: EnvVarName[]): void {
	const env = useEnv();
	const logger = useLogger();

	for (const key of keys) {
		const countValue = env[key];

		if (Number.isSafeInteger(countValue) && (countValue as number) >= 0) {
			continue;
		}

		logger.error(
			`"${key}" Environment Variable is ${JSON.stringify(String(countValue))}, `
				+ 'which is not a whole number of 0 or more.',
		);

		process.exit(1);
	}
}

/**
 * A number of bytes, or of a unit `bytes` knows. Checked before parsing:
 * `bytes` reads what follows the leading digits as nothing, `16k` as 16.
 */
const SIZE_PATTERN = /^\d+(?:\.\d+)?\s*(?:b|kb|mb|gb|tb|pb)?$/i;

/**
 * Refuse a size variable that is not a size of 0 or more, nor 0 or
 * `nonzeroMinimum` bytes or more when given, at boot like
 * {@link validateDurationEnv}. Read off `useEnv`, so an unset variable takes its
 * default.
 */
export function validateBytesEnv(keys: EnvVarName[], nonzeroMinimum = 0): void {
	const env = useEnv();
	const logger = useLogger();

	for (const key of keys) {
		const sizeValue = String(env[key]);

		const parsedBytes = SIZE_PATTERN.test(sizeValue)
			? parseBytesConfiguration(sizeValue)
			: null;

		if (parsedBytes === null) {
			logger.error(
				`"${key}" Environment Variable is ${JSON.stringify(env[key])}, `
					+ 'which is not a size of 0 or more.',
			);

			process.exit(1);
		}
		else if (parsedBytes > 0 && parsedBytes < nonzeroMinimum) {
			logger.error(
				`"${key}" Environment Variable is ${JSON.stringify(env[key])}, `
					+ `which is neither 0 nor a size of ${nonzeroMinimum} bytes or more.`,
			);

			process.exit(1);
		}
	}
}

/**
 * Refuse a variable set to none of `choices`, at boot like
 * {@link validateDurationEnv}. Read off `useEnv`, so an unset variable takes its
 * default.
 */
export function validateChoiceEnv(
	key: EnvVarName,
	choices: readonly string[],
): void {
	const env = useEnv();

	if (choices.includes(env[key] as string)) {
		return;
	}

	useLogger().error(
		`"${key}" Environment Variable is ${JSON.stringify(env[key])}, `
			+ `which is not one of ${choices.join(', ')}.`,
	);

	process.exit(1);
}

/** The `DB_CLIENT` values of the MS SQL Server and Oracle code this fork dropped. */
const DROPPED_DATABASE_CLIENTS = ['mssql', 'oracledb', 'oracle'];

const SUPPORTED_DATABASE_CLIENTS = [
	'pg',
	'cockroachdb',
	'mysql',
	'sqlite3',
	'redshift',
];

/**
 * Refuse a client variable naming a dropped dialect, at boot like
 * {@link validateDurationEnv}: its driver is no longer installed, and knex
 * would only say to install it.
 */
export function validateDatabaseClientEnv(keys: string[]): void {
	const env: Record<string, unknown> = useEnv(); // names built per connection

	for (const key of keys) {
		if (DROPPED_DATABASE_CLIENTS.includes(env[key] as string) === false) {
			continue;
		}

		useLogger().error(
			`${JSON.stringify(key)} Environment Variable is `
				+ `${JSON.stringify(env[key])}, which this build does not support: `
				+ `use one of ${SUPPORTED_DATABASE_CLIENTS.join(', ')}.`,
		);

		process.exit(1);
	}
}

/**
 * Refuse a variable naming a response header Node cannot write, which would
 * otherwise fail every response, at boot like {@link validateDurationEnv}. A
 * boolean is refused too: the variable turns its feature on by being set, so
 * `false` would turn it on under a header named `false`.
 */
export function validateHeaderNameEnv(key: EnvVarName): void {
	const env = useEnv();

	if (BOOLEANS.includes(String(env[key]).toLowerCase())) {
		useLogger().error(
			`"${key}" Environment Variable is ${JSON.stringify(env[key])}, `
				+ 'which reads as a boolean, not a header name: leave it unset '
				+ 'to send none.',
		);

		process.exit(1);
	}

	try {
		validateHeaderName(String(env[key]));
	}
	catch {
		useLogger().error(
			`"${key}" Environment Variable is ${JSON.stringify(env[key])}, `
				+ 'which is not a valid header name.',
		);

		process.exit(1);
	}
}

const UNREAD_VARIABLE_ADVICE: Record<string, string> = {
	EXTENSIONS_PATH: 'extensions load only as the dependencies of the'
		+ ' package.json in PACKAGE_FILE_LOCATION. Unset it.',
	AUTH_DISABLE_DEFAULT: 'leave "email" out of AUTH_PROVIDERS. Unset it.',
	AUTH_DEFAULT_ALLOW_PUBLIC_REGISTRATION:
		'rename it AUTH_EMAIL_ALLOW_PUBLIC_REGISTRATION.',
};

/**
 * Refuse a variable this build does not read, set by a deployment configured
 * for one that did.
 */
export function validateUnreadEnv(): void {
	const env: Record<string, unknown> = useEnv(); // reads names no longer declared

	for (const [key, advice] of Object.entries(UNREAD_VARIABLE_ADVICE)) {
		if (env[key] === undefined) {
			continue;
		}

		useLogger().error(
			`${JSON.stringify(key)} Environment Variable is `
				+ `${JSON.stringify(env[key])}, which this build does not read: `
				+ `${advice}`,
		);

		process.exit(1);
	}
}

/**
 * Refuse `EXTENSIONS_AUTO_MIGRATE` where it cannot do what it says: it migrates
 * on a watcher-triggered reload, so it needs `EXTENSIONS_AUTO_RELOAD`, and it
 * applies a bundle's schema changes unreviewed, which production must not.
 */
export function validateAutoMigrateEnv(): void {
	const env = useEnv();

	if (env['EXTENSIONS_AUTO_MIGRATE'] !== true) {
		return;
	}

	const nodeEnv = process.env['NODE_ENV'] || 'production';

	if (nodeEnv === 'production') {
		useLogger().error(
			'"EXTENSIONS_AUTO_MIGRATE" Environment Variable is true while'
				+ ` NODE_ENV is ${JSON.stringify(nodeEnv)}: production runs the`
				+ ' migrations of its bundles with "directus database migrate:latest".',
		);

		process.exit(1);
	}

	if (env['EXTENSIONS_AUTO_RELOAD'] !== true) {
		useLogger().error(
			'"EXTENSIONS_AUTO_MIGRATE" Environment Variable is true while'
				+ ' "EXTENSIONS_AUTO_RELOAD" is not: it migrates on the reload a'
				+ ' change in a bundle triggers.',
		);

		process.exit(1);
	}
}

/**
 * Refuse `MARKETPLACE_ENABLED=true` in production: there extensions change only
 * with a deploy (#627), so the variable closes the Marketplace elsewhere, never
 * opens it there.
 */
export function validateMarketplaceEnabledEnv(): void {
	if (useEnv()['MARKETPLACE_ENABLED'] !== true) {
		return;
	}

	const nodeEnv = process.env['NODE_ENV'] || 'production';

	if (nodeEnv === 'production') {
		useLogger().error(
			'"MARKETPLACE_ENABLED" Environment Variable is true while NODE_ENV is'
				+ ` ${JSON.stringify(nodeEnv)}: production changes its extensions`
				+ ' only with a deploy.',
		);

		process.exit(1);
	}
}

/**
 * Whether cors echoes any request's Origin as allowed for this `origin`: it
 * matches a string or a RegExp, and reads anything else by its truthiness, in
 * a list item by item (`CORS_ORIGIN=1` casts to the number 1).
 */
function reflectsAnyOrigin(corsOrigin: unknown): boolean {
	if (Array.isArray(corsOrigin)) {
		return corsOrigin.some(reflectsAnyOrigin);
	}

	return typeof corsOrigin !== 'string'
		&& !(corsOrigin instanceof RegExp)
		&& Boolean(corsOrigin);
}

/**
 * Refuse a `CORS_ORIGIN` cors reflects any Origin on (`true`, `1`) beside
 * `CORS_CREDENTIALS=true`: a browser sends the user's session cookie along, so
 * any site reads what the user reads.
 */
export function validateCorsOriginEnv(): void {
	const env = useEnv();

	if (
		env['CORS_ENABLED'] === true
		&& reflectsAnyOrigin(env['CORS_ORIGIN'])
		&& env['CORS_CREDENTIALS'] === true
	) {
		useLogger().error(
			`"CORS_ORIGIN" Environment Variable is ${JSON.stringify(env['CORS_ORIGIN'])}`
				+ ' while "CORS_CREDENTIALS" is'
				+ ` ${JSON.stringify(env['CORS_CREDENTIALS'])}, which lets any site`
				+ ' read what a logged-in user reads: list the allowed origins, or'
				+ ' set CORS_CREDENTIALS=false.',
		);

		process.exit(1);
	}
}

/**
 * Refuse the auth variables of a deployment configured for upstream's names, at
 * boot like {@link validateDurationEnv}: `default` in `AUTH_PROVIDERS`, an
 * `AUTH_<P>_DRIVER`, a `local` protocol, and an `email` provider on another
 * protocol than `password`. `email` is spelled out: `constants.ts` reads the
 * env as it loads.
 *
 * Point 51 A: reads the env as set, so it runs before the database check; the
 * refusals a preset or a protocol extension decides wait for
 * {@link validateAuthProtocolsEnv}.
 */
export function validateAuthProvidersEnv(): void {
	const env: Record<string, unknown> = useEnv(); // per-provider protocol names
	const refusalMessages: string[] = [];

	for (const providerName of listAuthProviderNames()) {
		// Upstream's password login, renamed `email`
		if (providerName === 'default') {
			refusalMessages.push(
				`${JSON.stringify('AUTH_PROVIDERS')} lists ${JSON.stringify(providerName)},`
					+ ' which this build does not read: the password login is'
					+ ` ${JSON.stringify('email')}.`,
			);

			continue;
		}

		// 236 A: every login of a provider of that name is refused
		if (providerName === MAIL_LINK_IDENTITY_KIND) {
			refusalMessages.push(
				`${JSON.stringify('AUTH_PROVIDERS')} lists ${JSON.stringify(providerName)},`
					+ ' the kind of the identity a mailed link writes:'
					+ ' name the provider otherwise.',
			);

			continue;
		}

		const oldEnvVarName = `AUTH_${providerName.toUpperCase()}_DRIVER`;
		const protocolEnvVarName = `AUTH_${providerName.toUpperCase()}_PROTOCOL`;

		// Upstream's `AUTH_<P>_DRIVER`, renamed `AUTH_<P>_PROTOCOL`
		if (env[oldEnvVarName] !== undefined) {
			refusalMessages.push(
				`${JSON.stringify(oldEnvVarName)} is now`
					+ ` ${JSON.stringify(protocolEnvVarName)},`
					+ ' rename it.',
			);
		}

		const emailRefusal = describeEmailProtocolRefusal(
			providerName,
			env[protocolEnvVarName],
		);

		// Upstream's `local` protocol, renamed `password`
		if (env[protocolEnvVarName] === 'local') {
			refusalMessages.push(
				`${JSON.stringify(protocolEnvVarName)} is`
					+ ` ${JSON.stringify('local')}: the protocol is now`
					+ ` ${JSON.stringify('password')}, rename it.`,
			);
		}
		else if (emailRefusal !== null) {
			refusalMessages.push(emailRefusal);
		}
	}

	exitOnRefusals(refusalMessages);
}

/**
 * Sets first the variables of each `AUTH_<P>_PRESET` the env leaves unset
 * (rule 7 A), then refuses a preset no extension registered, a provider with
 * no protocol, and a protocol no extension registered (rule 30 A).
 *
 * Point 51 A: runs once the extensions registered their presets and protocols.
 */
export function validateAuthProtocolsEnv(): void {
	const env: Record<string, unknown> = useEnv(); // per-provider protocol names
	const refusalMessages: string[] = [];

	for (const providerName of listAuthProviderNames()) {
		const presetRefusal = applyAuthProviderPreset(env, providerName);

		if (presetRefusal !== null) {
			refusalMessages.push(presetRefusal);

			continue;
		}

		const protocolEnvVarName = `AUTH_${providerName.toUpperCase()}_PROTOCOL`;
		const protocolName = env[protocolEnvVarName];
		const presetName = env[`AUTH_${providerName.toUpperCase()}_PRESET`];

		// Rule 7 A: the preset may set it too
		if (!protocolName && presetName === undefined) {
			refusalMessages.push(
				`AUTH_PROVIDERS lists ${JSON.stringify(providerName)}, but`
					+ ` ${JSON.stringify(protocolEnvVarName)} is not set.`,
			);
		}
		// Rule 61 B: an empty variable would hide the preset's protocol
		else if (protocolName === '') {
			refusalMessages.push(
				`${JSON.stringify(protocolEnvVarName)} is empty: unset it to take`
					+ ` the protocol of its preset ${JSON.stringify(presetName)}.`,
			);
		}
		else if (!protocolName) {
			refusalMessages.push(
				`AUTH_PROVIDERS lists ${JSON.stringify(providerName)}, but neither`
					+ ` ${JSON.stringify(protocolEnvVarName)} nor its preset`
					+ ` ${JSON.stringify(presetName)} is set to a protocol.`,
			);
		}
		else if (!listAuthProtocolNames().includes(String(protocolName))) {
			refusalMessages.push(
				`${JSON.stringify(protocolEnvVarName)} is ${JSON.stringify(protocolName)},`
					+ ' which no protocol is: use one of'
					+ ` ${quoteNames([...listAuthProtocolNames()].sort())}.`,
			);
		}
		else {
			// A preset's protocol, the env's one passed validateAuthProvidersEnv
			const emailRefusal = describeEmailProtocolRefusal(
				providerName,
				protocolName,
			);

			if (emailRefusal !== null) {
				refusalMessages.push(emailRefusal);
			}
		}
	}

	exitOnRefusals(refusalMessages);
}

/** The refusal of an `email` provider on another protocol than `password` */
function describeEmailProtocolRefusal(
	providerName: string,
	protocolName: unknown,
): string | null {
	if (
		providerName !== 'email'
		|| protocolName === undefined
		|| protocolName === 'password'
	) {
		return null;
	}

	return `${JSON.stringify('AUTH_EMAIL_PROTOCOL')}`
		+ ` is ${JSON.stringify(protocolName)},`
		+ ' which is not "password": the "email" provider logs in with a'
		+ ' password.';
}

function exitOnRefusals(refusalMessages: string[]): void {
	if (refusalMessages.length === 0) {
		return;
	}

	for (const refusalMessage of refusalMessages) {
		useLogger().error(refusalMessage);
	}

	process.exit(1);
}

/**
 * Sets each variable of the preset `AUTH_<P>_PRESET` names that the env leaves
 * unset (rule 7 A): the refusal of a name no extension registered, else null.
 */
// eslint-disable-next-line local/no-single-caller-function -- names rule 7 A
function applyAuthProviderPreset(
	env: Record<string, unknown>,
	providerName: string,
): string | null {
	const envVarPrefix = `AUTH_${providerName.toUpperCase()}_`;
	const presetEnvVarName = `${envVarPrefix}PRESET`;
	const presetName = env[presetEnvVarName];

	if (presetName === undefined) {
		return null;
	}

	const presetVars = findAuthProviderPreset(String(presetName));

	if (presetVars === undefined) {
		const presetNames = listAuthProviderPresetNames();

		const presetHint = presetNames.length === 0
			? 'no extension brings one'
			: `use one of ${quoteNames(presetNames)}`;

		return `${JSON.stringify(presetEnvVarName)} is ${JSON.stringify(presetName)},`
			+ ` which no preset is: ${presetHint}.`;
	}

	for (const [presetVarSuffix, presetValue] of Object.entries(presetVars)) {
		const presetEnvVarFullName = `${envVarPrefix}${presetVarSuffix}`;

		// The env wins over the preset
		if (env[presetEnvVarFullName] !== undefined) {
			continue;
		}

		// Rule 62 A: a preset's string casts the way the env's own does
		env[presetEnvVarFullName] = typeof presetValue === 'string'
			? castEnvVarValue(presetValue, getDefaultType(presetEnvVarFullName))
			: presetValue;
	}

	return null;
}

/** The out-of-scope features an `AUTH_<NAME>_PROTOCOL` turns on, by its value. */
const OUT_OF_SCOPE_AUTH_PROTOCOLS = ['ldap', 'saml'];

/**
 * Refuse a deployment turning on an out-of-scope feature it did not name in
 * `OUT_OF_SCOPE_FEATURES_ALLOWED`, at boot like {@link validateDurationEnv}:
 * untested code then runs only by choice, never by an inherited variable.
 * Refusing at boot rather than in the feature's own code leaves no request
 * half done, and keeps the refusal in one place blackbox can test.
 */
export function validateOutOfScopeFeaturesEnv(): void {
	const env: Record<string, unknown> = useEnv(); // per-provider protocol names
	const knownFeatureNames = Object.keys(OUT_OF_SCOPE_FEATURE_ISSUES);

	const allowedFeatureNames = allowedOutOfScopeFeatures();

	const refusalMessages = allowedFeatureNames
		.filter((featureName) => knownFeatureNames.includes(featureName) === false)
		.map((featureName) => {
			return '"OUT_OF_SCOPE_FEATURES_ALLOWED" Environment Variable names '
				+ `${JSON.stringify(featureName)}, which is not one of `
				+ `${knownFeatureNames.join(', ')}.`;
		});

	const usedFeatures: {
		envVarName: string;
		envVarValue: unknown;
		featureName: string;
	}[] = [];

	for (const providerName of listAuthProviderNames()) {
		const protocolEnvVarName = `AUTH_${providerName.toUpperCase()}_PROTOCOL`;

		const protocolName = String(env[protocolEnvVarName]);

		if (OUT_OF_SCOPE_AUTH_PROTOCOLS.includes(protocolName)) {
			usedFeatures.push({
				envVarName: protocolEnvVarName,
				envVarValue: protocolName,
				featureName: protocolName,
			});
		}
	}

	// The GraphQL controller is only built on a server serving websockets.
	if (
		env['WEBSOCKETS_ENABLED'] === true
		&& env['WEBSOCKETS_GRAPHQL_ENABLED'] === true
	) {
		usedFeatures.push({
			envVarName: 'WEBSOCKETS_GRAPHQL_ENABLED',
			envVarValue: true,
			featureName: 'websockets-graphql',
		});
	}

	if (env['EXTENSIONS_AUTO_RELOAD'] === true) {
		usedFeatures.push({
			envVarName: 'EXTENSIONS_AUTO_RELOAD',
			envVarValue: true,
			featureName: 'extensions-auto-reload',
		});
	}

	for (const { envVarName, envVarValue, featureName } of usedFeatures) {
		if (allowedFeatureNames.includes(featureName)) {
			continue;
		}

		refusalMessages.push(
			`${JSON.stringify(envVarName)} Environment Variable is `
				+ `${JSON.stringify(envVarValue)}, a feature out of the tested scope `
				+ `(${OUT_OF_SCOPE_FEATURE_ISSUES[featureName]}): add `
				+ `${JSON.stringify(featureName)} to OUT_OF_SCOPE_FEATURES_ALLOWED `
				+ 'to run it untested.',
		);
	}

	if (refusalMessages.length === 0) {
		return;
	}

	for (const refusalMessage of refusalMessages) {
		useLogger().error(refusalMessage);
	}

	process.exit(1);
}

/**
 * Refuse a page a mail or a redirect links to left unset, at boot like
 * {@link validateDurationEnv}: a link never falls back to /admin unless
 * USER_URLS_FALL_BACK_TO_ADMIN says so. A page set is an http(s) url, which a
 * mail links to as is.
 */
export function validateUserPageUrlsEnv(): void {
	const env = useEnv();
	const fallsBackToAdmin = env['USER_URLS_FALL_BACK_TO_ADMIN'] === true;

	exitOnRefusals(USER_PAGE_URL_VAR_NAMES.flatMap((pageVarName) => {
		const pageUrl = env[pageVarName];

		if (typeof pageUrl !== 'string' || pageUrl === '') {
			return fallsBackToAdmin
				? []
				: [toMissingPageUrlMessage(pageVarName)];
		}

		if (URL.canParse(pageUrl) && /^https?:$/.test(new URL(pageUrl).protocol)) {
			return [];
		}

		return [
			`${JSON.stringify(pageVarName)} Environment Variable is `
				+ `${JSON.stringify(pageUrl)}, which is not an http(s) url.`,
		];
	}));
}

/**
 * 322 A: refuse a `SUPPORT_ADDRESS` no mail reaches, at boot like
 * {@link validateDurationEnv}: the contact link of a page would open a mail to
 * it. Unset, no page links to one. An internal domain is taken.
 */
export function validateSupportAddressEnv(): void {
	const supportAddress = useEnv()['SUPPORT_ADDRESS'];

	const { error } = Joi.string().email({ tlds: false })
		.validate(supportAddress);

	exitOnRefusals(error
		? [`SUPPORT_ADDRESS is no email address: ${JSON.stringify(supportAddress)}`]
		: []);
}

/** `"a", "b"`: the names a refusal offers */
function quoteNames(offeredNames: string[]): string {
	return offeredNames.map((offeredName) => JSON.stringify(offeredName)).join(', ');
}
