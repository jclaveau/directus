import {
	InvalidCredentialsError,
	InvalidTokenError,
	ServiceUnavailableError,
} from '@directus/errors';
import { errors } from 'openid-client';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { toProtocolError, type ProtocolLogger } from './to-protocol-error.js';

const fakeLogger = { warn: vi.fn() };
const logger = fakeLogger as unknown as ProtocolLogger;

afterEach(() => {
	vi.resetAllMocks();
});

describe('toProtocolError', () => {
	test('answers an invalid token to a grant the provider refuses', () => {
		const grantError = new errors.OPError({ error: 'invalid_grant' });

		expect(toProtocolError(grantError, 'oauth2', 'github', logger))
			.toEqual(new InvalidTokenError());

		expect(fakeLogger.warn).toHaveBeenCalledExactlyOnceWith(
			grantError,
			'[oauth2:github] Invalid grant',
		);
	});

	test('names the protocol and the description of another answer', () => {
		const providerError = new errors.OPError({
			error: 'server_error',
			error_description: 'database down',
		});

		expect(toProtocolError(providerError, 'openid', 'oidc', logger))
			.toEqual(new ServiceUnavailableError({
				service: 'openid',
				reason: 'Service returned unexpected response: database down',
			}));

		expect(fakeLogger.warn).toHaveBeenCalledExactlyOnceWith(
			providerError,
			'[openid:oidc] Unknown OP error',
		);
	});

	test('answers invalid credentials to a response the client refuses', () => {
		const clientError = new errors.RPError('state mismatch');

		expect(toProtocolError(clientError, 'openid', 'oidc', logger))
			.toEqual(new InvalidCredentialsError());

		expect(fakeLogger.warn).toHaveBeenCalledExactlyOnceWith(
			clientError,
			'[openid:oidc] Unknown RP error',
		);
	});

	test('hands back an error of neither kind', () => {
		const otherError = new Error('socket closed');

		expect(toProtocolError(otherError, 'oauth2', 'github', logger))
			.toBe(otherError);

		expect(fakeLogger.warn).toHaveBeenCalledExactlyOnceWith(
			otherError,
			'[oauth2:github] Unknown error',
		);
	});
});
