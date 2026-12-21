import type {
	AuthProtocolContext,
	AuthProtocolOptions,
	User,
} from '@directus/extensions-sdk/scalabus';
import type { Client } from 'openid-client';
import {
	toProtocolError,
	type ProtocolLogger,
	type ProtocolName,
} from './to-protocol-error.js';

function readRefreshToken(
	user: User,
	logPrefix: string,
	logger: ProtocolLogger,
): string | undefined {
	const authData = user.identity?.auth_data;

	if (typeof authData !== 'string') {
		return authData?.['refreshToken'] as string | undefined;
	}

	try {
		// The reviver drops `__proto__` keys against prototype pollution
		return JSON.parse(authData, (dataKey, dataValue) => {
			return dataKey === '__proto__'
				? undefined
				: dataValue;
		})?.refreshToken;
	}
	catch {
		// 457: the data may hold the provider's refresh token, kept out of the logs
		logger.warn(
			`${logPrefix} Session data of identity`
				+ ` ${JSON.stringify(user.identity?.id)} isn't valid JSON`,
		);

		return undefined;
	}
}

/**
 * Refreshes the provider session of the identity `user` logged in with, and
 * stores the refresh token the provider rotated, if it did. Nothing to do for an
 * identity without one.
 */
export async function refreshStoredToken(
	user: User,
	{ context, dbOptions, protocolName, providerName, readClient }: {
		context: AuthProtocolContext;
		dbOptions: AuthProtocolOptions;
		protocolName: ProtocolName;
		providerName: string;
		readClient: () => Client | Promise<Client>;
	},
): Promise<void> {
	const { auth: authKit, logger } = context;

	const refreshToken = readRefreshToken(
		user,
		`[${protocolName}:${providerName}]`,
		logger,
	);

	if (!refreshToken) {
		return;
	}

	try {
		const providerClient = await readClient();
		const tokenSet = await providerClient.refresh(refreshToken);

		if (tokenSet.refresh_token && user.identity) {
			await authKit.updateIdentityAuthData(
				dbOptions,
				user.identity.id,
				JSON.stringify({ refreshToken: tokenSet.refresh_token }),
			);
		}
	}
	catch (caughtError) {
		throw toProtocolError(caughtError, protocolName, providerName, logger);
	}
}
