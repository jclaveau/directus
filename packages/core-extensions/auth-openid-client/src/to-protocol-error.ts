import {
	InvalidCredentialsError,
	InvalidTokenError,
	ServiceUnavailableError,
} from '@directus/errors';
import type { AuthProtocolContext } from '@directus/extensions-sdk/scalabus';
import { errors } from 'openid-client';

export type ProtocolName = 'oauth2' | 'openid';

export type ProtocolLogger = AuthProtocolContext['logger'];

/** The api error a failed call to the provider becomes, logged on the way */
export function toProtocolError(
	caughtError: any,
	protocolName: ProtocolName,
	providerName: string,
	logger: ProtocolLogger,
): any {
	const logPrefix = `[${protocolName}:${providerName}]`;

	if (caughtError instanceof errors.OPError) {
		if (caughtError.error === 'invalid_grant') {
			logger.warn(caughtError, `${logPrefix} Invalid grant`);
			return new InvalidTokenError();
		}

		logger.warn(caughtError, `${logPrefix} Unknown OP error`);

		return new ServiceUnavailableError({
			service: protocolName,
			reason: 'Service returned unexpected response:'
				+ ` ${caughtError.error_description}`,
		});
	}
	else if (caughtError instanceof errors.RPError) {
		logger.warn(caughtError, `${logPrefix} Unknown RP error`);
		return new InvalidCredentialsError();
	}

	logger.warn(caughtError, `${logPrefix} Unknown error`);
	return caughtError;
}
