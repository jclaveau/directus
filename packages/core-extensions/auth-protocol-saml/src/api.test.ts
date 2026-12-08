import type { AuthProtocolFactory } from '@directus/extensions-sdk/scalabus';
import { describe, expect, test, vi } from 'vitest';
import bundleApi from './api.js';

vi.mock('samlify', () => {
	return { setSchemaValidator: vi.fn() };
});

vi.mock('@authenio/samlify-node-xmllint', () => ({}));

describe('bundle api', () => {
	test('declares the saml protocol', () => {
		expect(bundleApi).toEqual({
			format: 'scalabus/1',
			entries: [
				{
					type: 'auth-protocol',
					name: 'saml',
					config: expect.any(Function),
				},
			],
		});
	});

	test('its factory gives the class and the router of a flow', () => {
		class FakePasswordAuthProtocol {}

		// as any: the context stub carries only what the factory reads
		const protocolConfig = (
			bundleApi.entries[0]!.config as AuthProtocolFactory
		)({
			logger: {},
			env: {},
			services: {},
			auth: {
				PasswordAuthProtocol: FakePasswordAuthProtocol,
				asyncHandler: vi.fn((routeHandler) => routeHandler),
				checkAuthRateLimit: vi.fn(),
			},
		} as any);

		expect(protocolConfig.protocolClass.prototype)
			.toBeInstanceOf(FakePasswordAuthProtocol);

		expect(protocolConfig.createRouter('saml', 'link')!.stack.map(
			(layer: any) => layer.route?.path,
		)).toStrictEqual(['/']);

		// TODO(#777): SAML proves no account again yet
		expect(protocolConfig.createRouter('saml', 'reauthenticate'))
			.toBe(undefined);
	});
});
