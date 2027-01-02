import { describe, expect, test, vi } from 'vitest';
import bundleApi from './api.js';
import { createOpenIDAuthProtocol } from './openid-protocol.js';

describe('bundle api', () => {
	test('declares the openid auth protocol', () => {
		expect(bundleApi).toEqual({
			format: 'scalabus/1',
			entries: [
				{
					type: 'auth-protocol',
					name: 'openid',
					config: createOpenIDAuthProtocol,
				},
			],
		});
	});

	test('routes each flow through the shared sso router (point 53 A)', () => {
		const createSsoAuthRouter = vi.fn(() => 'sso-router');

		expect(createOpenIDAuthProtocol({
			auth: { PasswordAuthProtocol: class {}, createSsoAuthRouter },
		} as any).createRouter('oidc', 'link')).toBe('sso-router');

		expect(createSsoAuthRouter).toHaveBeenCalledExactlyOnceWith(
			'oidc',
			'openid',
			'link',
		);
	});
});
