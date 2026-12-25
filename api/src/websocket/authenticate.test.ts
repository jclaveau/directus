import { HitRateLimitError, InvalidCredentialsError } from '@directus/errors';
import type { Accountability } from '@directus/types';
import type { IncomingMessage } from 'node:http';
import type { Mock } from 'vitest';
import { describe, expect, test, vi } from 'vitest';
import emitter from '../emitter.js';
import { spendAuthBudget } from '../middleware/rate-limiter-auth.js';
import { getAccountabilityForToken } from '../utils/get-accountability-for-token.js';
import { authenticateConnection, authenticationSuccess } from './authenticate.js';
import { WebSocketError } from './errors.js';
import type { WebSocketAuthMessage } from './messages.js';
import { getExpiresAtForToken } from './utils/get-expires-at-for-token.js';

vi.mock('../utils/get-accountability-for-token', () => ({
	getAccountabilityForToken: vi.fn().mockReturnValue({
		role: null, // minimum viable accountability
	} as Accountability),
}));

vi.mock('../emitter');

vi.mock('../utils/get-permissions', () => ({
	getPermissions: vi.fn(),
}));

vi.mock('./utils/get-expires-at-for-token', () => ({
	getExpiresAtForToken: vi.fn(),
}));

vi.mock('../utils/get-schema');

const { authenticationLogin } = vi.hoisted(() => {
	return {
		authenticationLogin: vi.fn().mockReturnValue({
			accessToken: '123',
			refreshToken: 'refresh',
			expires: 123456,
		}),
	};
});

const { loggerError } = vi.hoisted(() => {
	return { loggerError: vi.fn() };
});

vi.mock('../logger/index.js', () => {
	return { useLogger: () => ({ error: loggerError }) };
});

vi.mock('../middleware/rate-limiter-auth.js', () => {
	return { default: vi.fn(), spendAuthBudget: vi.fn() };
});

vi.mock('../services/authentication', () => ({
	AuthenticationService: vi.fn(function () {
		return {
			login: authenticationLogin,
			refresh: vi.fn().mockReturnValue({
				accessToken: '456',
				refreshToken: 'refresh',
			}),
		};
	}),
}));

vi.mock('../database');

describe('authenticateConnection', () => {
	test('Success with email/password', async () => {
		const TIMESTAMP = 123456789;
		(getExpiresAtForToken as Mock).mockReturnValue(TIMESTAMP);

		const result = await authenticateConnection(
			{
				type: 'auth',
				email: 'email',
				password: 'password',
			} as WebSocketAuthMessage,
			undefined,
			{ headers: {} } as IncomingMessage,
		);

		expect(result).toStrictEqual({
			accountability: { role: null },
			expires_at: TIMESTAMP,
			refresh_token: 'refresh',
		});
	});

	test('a socket login spends the budget of its upgrade request', async () => {
		const upgradeRequest = { headers: {} } as IncomingMessage;

		await authenticateConnection(
			{
				type: 'auth',
				email: 'ann@example.com',
				password: 'guess-1',
			} as WebSocketAuthMessage,
			undefined,
			upgradeRequest,
		);

		expect(vi.mocked(spendAuthBudget).mock.lastCall).toStrictEqual([
			upgradeRequest,
		]);
	});

	test('past the budget, a socket login checks no password', async () => {
		vi.mocked(spendAuthBudget).mockRejectedValueOnce(new HitRateLimitError({
			limit: 1,
			reset: new Date(Date.now() + 45_000),
		}));

		authenticationLogin.mockClear();

		await expect(authenticateConnection(
			{
				type: 'auth',
				uid: 'guess-2',
				email: 'ann@example.com',
				password: 'guess-2',
			} as WebSocketAuthMessage,
			undefined,
			{ headers: {} } as IncomingMessage,
		)).rejects.toStrictEqual(new WebSocketError(
			'auth',
			'REQUESTS_EXCEEDED',
			'Too many requests, retry after 45s.',
			'guess-2',
		));

		expect(authenticationLogin).not.toHaveBeenCalled();
	});

	test('a socket login with no upgrade request is refused', async () => {
		authenticationLogin.mockClear();

		await expect(authenticateConnection({
			type: 'auth',
			email: 'ann@example.com',
			password: 'guess-1',
		} as WebSocketAuthMessage)).rejects.toStrictEqual(new WebSocketError(
			'auth',
			'AUTH_FAILED',
			'Authentication failed.',
			undefined,
		));

		expect(authenticationLogin).not.toHaveBeenCalled();

		expect(loggerError.mock.calls).toStrictEqual([
			['A socket login has no upgrade request to spend the auth budget of'],
		]);
	});

	test('Success with refresh_token', async () => {
		const TIMESTAMP = 987654;
		(getExpiresAtForToken as Mock).mockReturnValue(TIMESTAMP);

		vi.mocked(spendAuthBudget).mockClear();

		const result = await authenticateConnection({
			type: 'auth',
			refresh_token: 'refresh_token',
		} as WebSocketAuthMessage);

		expect(spendAuthBudget).not.toHaveBeenCalled();

		expect(result).toStrictEqual({
			accountability: { role: null },
			expires_at: TIMESTAMP,
			refresh_token: 'refresh',
		});
	});

	test('Success with access_token', async () => {
		const TIMESTAMP = 456987;
		(getExpiresAtForToken as Mock).mockReturnValue(TIMESTAMP);

		vi.mocked(spendAuthBudget).mockClear();

		const result = await authenticateConnection({
			type: 'auth',
			access_token: 'access_token',
		} as WebSocketAuthMessage);

		expect(spendAuthBudget).not.toHaveBeenCalled();

		expect(result).toStrictEqual({
			accountability: { role: null },
			expires_at: TIMESTAMP,
			refresh_token: undefined,
		});
	});

	test('Short-circuits when authenticate filter is used', async () => {
		const TIMESTAMP = 456987;
		(getExpiresAtForToken as Mock).mockReturnValue(TIMESTAMP);

		const customAccountability = { admin: true };

		vi.mocked(emitter.emitFilter).mockResolvedValueOnce(customAccountability);

		const { accountability } = await authenticateConnection({
			type: 'auth',
			access_token: 'access_token',
		} as WebSocketAuthMessage);

		expect(accountability).toEqual(customAccountability);
	});

	test('Failure token expired', async () => {
		(getAccountabilityForToken as Mock).mockImplementation(() => {
			throw new InvalidCredentialsError();
		});

		await expect(() =>
			authenticateConnection({
				type: 'auth',
				access_token: 'expired',
			} as WebSocketAuthMessage),
		).rejects.toThrow('Authentication failed.');
	});

	test('Failure authentication failed', async () => {
		await expect(() =>
			authenticateConnection({
				type: 'auth',
				access_token: '',
			} as WebSocketAuthMessage),
		).rejects.toThrow('Authentication failed.');
	});
});

describe('authenticationSuccess', () => {
	test('without uid', async () => {
		const result = authenticationSuccess();
		expect(result).toBe('{"type":"auth","status":"ok"}');
	});

	test('with uid', async () => {
		const result = authenticationSuccess('123456');
		expect(result).toBe('{"type":"auth","status":"ok","uid":"123456"}');
	});
});
