import { HitRateLimitError } from '@directus/errors';
import type { Accountability } from '@directus/types';
import type { IncomingMessage } from 'node:http';
import { EMAIL_AUTH_PROVIDER } from '../constants.js';
import getDatabase from '../database/index.js';
import emitter from '../emitter.js';
import { useLogger } from '../logger/index.js';
import { spendAuthBudget } from '../middleware/rate-limiter-auth.js';
import { createDefaultAccountability } from '../permissions/utils/create-default-accountability.js';
import { AuthenticationService } from '../services/index.js';
import { getAccountabilityForToken } from '../utils/get-accountability-for-token.js';
import { getSchema } from '../utils/get-schema.js';
import { isEqual } from '../utils/lodash-es-used.js';
import { WebSocketError } from './errors.js';
import type { BasicAuthMessage, WebSocketResponse } from './messages.js';
import type { AuthenticationState } from './types.js';
import { getExpiresAtForToken } from './utils/get-expires-at-for-token.js';

export async function authenticateConnection(
	message: BasicAuthMessage & Record<string, any>,
	accountabilityOverrides?: Partial<Accountability>,
	upgradeRequest?: IncomingMessage,
): Promise<AuthenticationState> {
	let access_token: string | undefined, refresh_token: string | undefined;

	try {
		if ('email' in message && 'password' in message) {
			// No request to spend a budget from: refused rather than unlimited
			if (upgradeRequest === undefined) { // bb-unit-only: every password login passes its upgrade request
				const missingRequestMessage
					= 'A socket login has no upgrade request to spend the auth budget of';

				useLogger().error(missingRequestMessage);
				throw new Error(missingRequestMessage);
			}

			await spendAuthBudget(upgradeRequest);
			const authenticationService = new AuthenticationService({ schema: await getSchema() });

			const { accessToken, refreshToken } = await authenticationService.login(
				EMAIL_AUTH_PROVIDER,
				message,
			);

			access_token = accessToken;
			refresh_token = refreshToken;
		}

		if ('refresh_token' in message) {
			const authenticationService = new AuthenticationService({ schema: await getSchema() });
			const { accessToken, refreshToken } = await authenticationService.refresh(message.refresh_token);
			access_token = accessToken;
			refresh_token = refreshToken;
		}

		if ('access_token' in message) {
			access_token = message.access_token;
		}

		if (!access_token) throw new Error();

		const defaultAccountability = createDefaultAccountability(accountabilityOverrides);

		const authenticationState = {
			accountability: defaultAccountability,
			expires_at: getExpiresAtForToken(access_token),
			refresh_token,
		} as AuthenticationState;

		const customAccountability = await emitter.emitFilter(
			'websocket.authenticate',
			defaultAccountability,
			{
				message,
			},
			{
				database: getDatabase(),
				schema: null,
				accountability: null,
			},
		);

		if (customAccountability && isEqual(customAccountability, defaultAccountability) === false) {
			authenticationState.accountability = customAccountability;
		} else {
			authenticationState.accountability = await getAccountabilityForToken(access_token, defaultAccountability);
		}

		return authenticationState;
	}
	catch (connectionAuthError) {
		// 1 A: past the budget the client learns to wait, not to retry
		if (connectionAuthError instanceof HitRateLimitError) {
			throw new WebSocketError(
				'auth',
				connectionAuthError.code,
				connectionAuthError.message,
				message['uid'],
			);
		}

		throw new WebSocketError('auth', 'AUTH_FAILED', 'Authentication failed.', message['uid']);
	}
}

export function authenticationSuccess(uid?: string | number, refresh_token?: string): string {
	const message: WebSocketResponse = {
		type: 'auth',
		status: 'ok',
	};

	if (uid !== undefined) {
		message.uid = uid;
	}

	if (refresh_token !== undefined) {
		message['refresh_token'] = refresh_token;
	}

	return JSON.stringify(message);
}
