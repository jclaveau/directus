import type { AuthProtocolContext } from '@directus/extensions-sdk/scalabus';
import { describe, expect, test, vi } from 'vitest';
import bundleApi from './api.js';
import { createOAuth2AuthProtocol } from './oauth2-protocol.js';

describe('bundle api', () => {
	test('declares the oauth2 protocol', () => {
		expect(bundleApi).toEqual({
			format: 'scalabus/1',
			entries: [
				{
					type: 'auth-protocol',
					name: 'oauth2',
					config: createOAuth2AuthProtocol,
				},
			],
		});
	});

	test('serves a flow with the shared sso router', () => {
		const createSsoAuthRouter = vi.fn(() => 'sso-router');

		expect(createOAuth2AuthProtocol({
			auth: { PasswordAuthProtocol: class {}, createSsoAuthRouter },
		} as unknown as AuthProtocolContext).createRouter('github', 'link'))
			.toBe('sso-router');

		expect(createSsoAuthRouter).toHaveBeenCalledExactlyOnceWith(
			'github',
			'oauth2',
			'link',
		);
	});
});
