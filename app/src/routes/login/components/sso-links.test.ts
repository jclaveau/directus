import { mount } from '@vue/test-utils';
import { beforeEach, expect, test, vi } from 'vitest';
import { createI18n } from 'vue-i18n';
import SsoLinks from './sso-links.vue';

vi.mock('vue-router', () => ({ useRoute: () => ({ query: {} }) }));
vi.mock('@/lang', () => ({ translateAPIError: vi.fn() }));

const i18n = createI18n({ legacy: false });

vi.spyOn(i18n.global, 't').mockImplementation((key: any) => key);

beforeEach(() => {
	(window as any).happyDOM.setURL('http://localhost:8080/admin/register');
});

test('a register link starts each provider that registers (point 12 A)', () => {
	const wrapper = mount(SsoLinks, {
		props: {
			providers: [
				{ name: 'acme', protocol: 'oauth2', allowPublicRegistration: true },
				{ name: 'corp', protocol: 'saml', allowPublicRegistration: true },
				{ name: 'okta', protocol: 'openid', allowPublicRegistration: false },
				{ name: 'ldap', protocol: 'ldap', allowPublicRegistration: true },
			],
			ssoPurpose: 'register',
		},
		global: { plugins: [i18n] },
		shallow: true,
	});

	expect(wrapper.findAll('a.sso-link').map((link) => link.attributes('href')))
		.toEqual([
			'http://localhost:8080/users/register/acme'
			+ '?redirect=http%3A%2F%2Flocalhost%3A8080%2Fadmin%2Flogin%3Fcontinue%3D',
			'http://localhost:8080/users/register/corp'
			+ '?redirect=http%3A%2F%2Flocalhost%3A8080%2Fadmin%2Flogin%3Fcontinue%3D',
		]);
});

test('a login link starts the login of every sso provider', () => {
	const wrapper = mount(SsoLinks, {
		props: {
			providers: [
				{ name: 'acme', protocol: 'oauth2' },
				{ name: 'corp', protocol: 'saml' },
			],
		},
		global: { plugins: [i18n] },
		shallow: true,
	});

	expect(wrapper.findAll('a.sso-link').map((link) => link.attributes('href')))
		.toEqual([
			'http://localhost:8080/auth/login/acme?redirect=http%3A%2F%2Flocalhost'
			+ '%3A8080%2Fadmin%2Fregister%3Fcontinue%3D',
			'http://localhost:8080/auth/login/corp?redirect=http%3A%2F%2Flocalhost'
			+ '%3A8080%2Fadmin%2Fregister%3Fcontinue%3D',
		]);
});
