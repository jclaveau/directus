import { expect, it } from 'vitest';
import { getAuthEndpoint } from '../src/rest/utils/get-auth-endpoint.js';

it('logs in through the email provider by default', () => {
	expect(getAuthEndpoint()).toBe('/auth/login/email');
});

it('logs in through the provider it is given', () => {
	expect(getAuthEndpoint('ldap')).toBe('/auth/login/ldap');
});
