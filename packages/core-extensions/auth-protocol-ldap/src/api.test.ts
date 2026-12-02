import { describe, expect, test } from 'vitest';
import bundleApi from './api.js';
import { createLdapProtocol } from './ldap-protocol.js';

describe('bundle api', () => {
	test('declares the ldap protocol', () => {
		expect(bundleApi).toEqual({
			format: 'scalabus/1',
			entries: [
				{
					type: 'auth-protocol',
					name: 'ldap',
					config: createLdapProtocol,
				},
			],
		});
	});
});
