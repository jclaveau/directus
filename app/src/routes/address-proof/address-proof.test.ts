import { useAppStore } from '@directus/stores';
import { createTestingPinia } from '@pinia/testing';
import { createHead } from '@unhead/vue';
import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, expect, test, vi } from 'vitest';
import { createMemoryHistory, createRouter } from 'vue-router';

vi.mock('@/api', () => ({ default: { post: vi.fn() } }));
vi.mock('@/auth', () => ({ logout: vi.fn() }));

import api from '@/api';
import { logout } from '@/auth';
import VButton from '@/components/v-button.vue';
import VInput from '@/components/v-input.vue';
import { i18n } from '@/lang';
import AddressProofPage from './address-proof.vue';

// {"address":"eve@proton.me","providers":["discord","email"],
//  "canRegister":true,"identity":{"kind":"google","value":"1088"}}
const LOGIN_TOKEN = 'e30.'
	+ 'eyJhZGRyZXNzIjoiZXZlQHByb3Rvbi5tZSIsInByb3ZpZGVycyI6WyJkaXNjb3JkIiwi'
	+ 'ZW1haWwiXSwiY2FuUmVnaXN0ZXIiOnRydWUsImlkZW50aXR5Ijp7ImtpbmQiOiJnb29n'
	+ 'bGUiLCJ2YWx1ZSI6IjEwODgifX0.signature';

// {"address":"eve@proton.me","providers":["email"],"canRegister":false,
//  "takeBackTo":"mallory"}
const TAKE_BACK_TOKEN = 'e30.'
	+ 'eyJhZGRyZXNzIjoiZXZlQHByb3Rvbi5tZSIsInByb3ZpZGVycyI6WyJlbWFpbCJdLCJj'
	+ 'YW5SZWdpc3RlciI6ZmFsc2UsInRha2VCYWNrVG8iOiJtYWxsb3J5In0'
	+ '.signature';

async function mountPage(pagePath: string, authenticated: boolean) {
	const testRouter = createRouter({
		history: createMemoryHistory(),
		routes: ['/login', '/content', '/address-proof'].map((routePath) => {
			return { path: routePath, component: { template: '<div />' } };
		}),
	});

	await testRouter.push(pagePath);

	const testPinia = createTestingPinia({
		createSpy: vi.fn,
		initialState: {
			serverStore: {
				info: { supportAddress: 'hello@example.com' },
				auth: {
					providers: [
						{ name: 'discord', protocol: 'oauth2' },
						{ name: 'google', protocol: 'openid' },
						{ name: 'email', protocol: 'password' },
					],
				},
			},
		},
	});

	useAppStore(testPinia).authenticated = authenticated;

	const wrapper = mount(AddressProofPage, {
		global: {
			plugins: [i18n, testRouter, testPinia, createHead()],
			components: {
				VButton,
				VInput,
				PublicView: { template: '<div><slot /></div>' },
				VNotice: { template: '<div class="v-notice"><slot /></div>' },
			},
			directives: { focus: {}, tooltip: {} },
			stubs: { VIcon: true, VProgressCircular: true },
		},
	});

	await flushPromises();

	return { wrapper, testRouter };
}

beforeEach(() => {
	sessionStorage.clear();
	vi.mocked(api.post).mockReset();
	vi.mocked(logout).mockReset();
});

test('takes the proof out of the url and tells who holds it', async () => {
	const { wrapper, testRouter } = await mountPage(
		`/address-proof#proof=${LOGIN_TOKEN}`,
		false,
	);

	expect(testRouter.currentRoute.value.fullPath).toBe('/address-proof');

	expect(wrapper.find('.intro').text()).toBe(
		'eve@proton.me is on another account. Is that account yours?'
		+ ' Log in to it to add Google there.',
	);

	expect(api.post).not.toHaveBeenCalled();
});

test('a link never claims on the session already open', async () => {
	const { wrapper } = await mountPage(
		`/address-proof#proof=${LOGIN_TOKEN}`,
		true,
	);

	expect(api.post).not.toHaveBeenCalled();
	expect(wrapper.find('.confirm-proof').exists()).toBe(true);
});

test('logging in to the account claims the address (173.1 A)', async () => {
	vi.mocked(api.post).mockResolvedValue({});

	const { wrapper, testRouter } = await mountPage(
		`/address-proof#proof=${LOGIN_TOKEN}`,
		false,
	);

	await wrapper.find('.open-login button').trigger('click');
	await flushPromises();

	expect(testRouter.currentRoute.value.fullPath)
		.toBe('/login?redirect=/address-proof');

	const { wrapper: pageAfterLogin } = await mountPage('/address-proof', true);

	expect(api.post).toHaveBeenCalledWith('/users/emails/verify-proven', {
		proof: LOGIN_TOKEN,
	});

	expect(pageAfterLogin.find('.outcome').text())
		.toBe('eve@proton.me is verified on your account.');
});

test('the account\'s password claims the address', async () => {
	vi.mocked(api.post).mockResolvedValue({});

	const { wrapper } = await mountPage(
		`/address-proof#proof=${LOGIN_TOKEN}`,
		false,
	);

	await wrapper.find('.account-password input').setValue('p4ss');
	await wrapper.find('.account-login').trigger('submit');
	await flushPromises();

	expect(api.post).toHaveBeenCalledWith('/users/emails/verify-proven', {
		proof: LOGIN_TOKEN,
		password: 'p4ss',
	});
});

test('a TFA account claims with its OTP and password (462 A)', async () => {
	vi.mocked(api.post).mockRejectedValueOnce({
		response: {
			data: {
				errors: [{
					message: 'Invalid user OTP.',
					extensions: { code: 'INVALID_OTP' },
				}],
			},
		},
	});

	const { wrapper } = await mountPage(
		`/address-proof#proof=${LOGIN_TOKEN}`,
		false,
	);

	await wrapper.find('.account-password input').setValue('p4ss');
	await wrapper.find('.account-login').trigger('submit');
	await flushPromises();

	expect(wrapper.find('.refusal').exists()).toBe(false);

	vi.mocked(api.post).mockResolvedValueOnce({});

	await wrapper.find('.account-otp input').setValue('123456');
	await wrapper.find('.account-login').trigger('submit');
	await flushPromises();

	expect(vi.mocked(api.post).mock.calls).toStrictEqual([
		['/users/emails/verify-proven', { proof: LOGIN_TOKEN, password: 'p4ss' }],
		['/users/emails/verify-proven', {
			proof: LOGIN_TOKEN,
			password: 'p4ss',
			otp: '123456',
		}],
	]);

	expect(wrapper.find('.outcome').text())
		.toBe('eve@proton.me is verified on your account.');
});

test('the session of another account asks the right login', async () => {
	vi.mocked(api.post).mockRejectedValue({
		response: {
			data: {
				errors: [{
					message: 'Log in to this account with Discord or a password first.',
					extensions: { code: 'ACCOUNT_LOGIN_REQUIRED' },
				}],
			},
		},
	});

	const { wrapper } = await mountPage(
		`/address-proof#proof=${LOGIN_TOKEN}`,
		true,
	);

	await wrapper.find('.confirm-proof button').trigger('click');
	await flushPromises();

	expect(wrapper.find('.refusal').text())
		.toBe('Log in to this account with Discord or a password first.');

	await wrapper.find('.open-login button').trigger('click');
	await flushPromises();

	expect(logout).toHaveBeenCalledWith({ navigate: false });
});

test('a new account warns before it takes the address', async () => {
	vi.mocked(api.post).mockResolvedValue({ data: { data: { id: 'new' } } });

	const { wrapper } = await mountPage(
		`/address-proof#proof=${LOGIN_TOKEN}`,
		false,
	);

	await wrapper.find('.open-register button').trigger('click');

	expect(api.post).not.toHaveBeenCalled();

	expect(wrapper.find('.move-warning p').text()).toBe(
		'Another account uses eve@proton.me. Opening a new account takes the'
		+ ' address away from it. If the old account has no other way to log in,'
		+ ' only an administrator can recover it and its data. Continue only if'
		+ ' that account isn\'t yours.',
	);

	expect(wrapper.find('.contact-link').attributes('href'))
		.toBe('mailto:hello%40example.com');

	expect(wrapper.find('.new-password').exists()).toBe(false);

	await wrapper.find('.register-proven-address').trigger('submit');
	await flushPromises();

	expect(api.post).toHaveBeenCalledWith('/users/register/proven-address', {
		proof: LOGIN_TOKEN,
	});

	expect(wrapper.find('.outcome').text())
		.toBe('Your new account is open with eve@proton.me. Sign in to it.');
});

test('an address asked from an account is taken back to it', async () => {
	vi.mocked(api.post).mockResolvedValue({});

	const { wrapper } = await mountPage(
		`/address-proof#proof=${TAKE_BACK_TOKEN}`,
		true,
	);

	expect(wrapper.find('.open-register').exists()).toBe(false);

	await wrapper.find('.confirm-proof button').trigger('click');
	await flushPromises();

	expect(api.post).toHaveBeenCalledWith('/users/me/emails/take-back-unverified', {
		proof: TAKE_BACK_TOKEN,
	});

	expect(wrapper.find('.outcome').text())
		.toBe('eve@proton.me is now on your account.');
});

test('an unreadable or missing proof shows it no longer works', async () => {
	const { wrapper } = await mountPage('/address-proof#proof=broken', false);

	expect(wrapper.find('.no-proof').exists()).toBe(true);
	expect(wrapper.find('.open-login').exists()).toBe(false);
});
