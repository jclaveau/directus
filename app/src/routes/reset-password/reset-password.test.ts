import { useAppStore } from '@directus/stores';
import { createTestingPinia } from '@pinia/testing';
import { createHead } from '@unhead/vue';
import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, expect, test, vi } from 'vitest';
import { createMemoryHistory, createRouter } from 'vue-router';

vi.mock('@/api', () => ({ default: { post: vi.fn() } }));
vi.mock('@/auth', () => ({ logout: vi.fn() }));

import api from '@/api';
import VButton from '@/components/v-button.vue';
import VInput from '@/components/v-input.vue';
import { i18n } from '@/lang';
import ResetPasswordPage from './reset-password.vue';

// {"email":"eve@proton.me","scope":"password-reset"}
const RESET_TOKEN = 'e30.'
	+ 'eyJlbWFpbCI6ImV2ZUBwcm90b24ubWUiLCJzY29wZSI6InBhc3N3b3JkLXJlc2V0In0'
	+ '.signature';

// {"address":"eve@proton.me","providers":["email"],"canRegister":true}
const PENDING_TOKEN = 'e30.'
	+ 'eyJhZGRyZXNzIjoiZXZlQHByb3Rvbi5tZSIsInByb3ZpZGVycyI6WyJlbWFpbCJdLCJj'
	+ 'YW5SZWdpc3RlciI6dHJ1ZX0.signature';

async function mountPage(pagePath: string) {
	const testRouter = createRouter({
		history: createMemoryHistory(),
		routes: ['/login', '/reset-password', '/pending-address']
			.map((routePath) => {
				return { path: routePath, component: { template: '<div />' } };
			}),
	});

	await testRouter.push(pagePath);

	const testPinia = createTestingPinia({
		createSpy: vi.fn,
		initialState: {
			serverStore: {
				info: { contactAddress: null },
				auth: { providers: [{ name: 'email', protocol: 'password' }] },
			},
		},
	});

	useAppStore(testPinia).authenticated = false;

	const wrapper = mount(ResetPasswordPage, {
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

	return wrapper;
}

beforeEach(() => {
	vi.mocked(api.post).mockReset();
});

test('a reset link sets the password', async () => {
	vi.mocked(api.post).mockResolvedValue({});
	const wrapper = await mountPage(`/reset-password?token=${RESET_TOKEN}`);

	await wrapper.find('input[type="password"]').setValue('n3w');
	await wrapper.find('form').trigger('submit');
	await flushPromises();

	expect(api.post).toHaveBeenCalledWith('/auth/password/reset', {
		password: 'n3w',
		token: RESET_TOKEN,
	});

	expect(wrapper.find('.v-button a').attributes('href')).toBe('/login');
});

test('a login added since the mail goes to its page (173.3 A)', async () => {
	vi.mocked(api.post).mockRejectedValue({
		response: {
			data: {
				errors: [{
					message: 'This account also opens with Discord.',
					extensions: {
						code: 'ADDRESS_ON_OTHER_ACCOUNT',
						pending: 'x.y.z',
					},
				}],
			},
		},
	});

	const wrapper = await mountPage(`/reset-password?token=${RESET_TOKEN}`);

	await wrapper.find('input[type="password"]').setValue('n3w');
	await wrapper.find('form').trigger('submit');
	await flushPromises();

	expect(wrapper.find('.v-notice').text())
		.toBe('This account also opens with Discord.');

	expect(wrapper.find('.open-pending a').attributes('href'))
		.toBe('/pending-address#pending=x.y.z');
});

test('the account is logged in to before its reset (173.3 A)', async () => {
	vi.mocked(api.post)
		.mockRejectedValueOnce({
			response: {
				data: {
					errors: [{
						message: 'Log in to this account with a password first.',
						extensions: {
							code: 'ACCOUNT_LOGIN_REQUIRED',
							providers: ['email'],
						},
					}],
				},
			},
		})
		.mockResolvedValueOnce({});

	const wrapper = await mountPage(
		`/reset-password?verify=a.b.c&token=${RESET_TOKEN}`,
	);

	expect(wrapper.find('.account-login').exists()).toBe(true);

	await wrapper.find('.account-password input').setValue('p4ss');
	await wrapper.find('.account-login').trigger('submit');
	await flushPromises();

	expect(api.post).toHaveBeenLastCalledWith('/users/emails/verify', {
		token: 'a.b.c',
		password: 'p4ss',
	});

	expect(wrapper.find('.account-login').exists()).toBe(false);
	expect(wrapper.find('input[type="password"]').exists()).toBe(true);
});

test('"not my account" warns, then opens a new one (187 A)', async () => {
	vi.mocked(api.post).mockResolvedValue({ data: { data: { id: 'new' } } });

	const wrapper = await mountPage(`/reset-password?pending=${PENDING_TOKEN}`);

	expect(api.post).not.toHaveBeenCalled();
	expect(wrapper.find('h1').text()).toBe('Open a new account');
	expect(wrapper.find('.move-warning').exists()).toBe(true);
	expect(wrapper.find('.contact-link').exists()).toBe(false);

	await wrapper.find('.new-password input').setValue('n3w');
	await wrapper.find('.register-address').trigger('submit');
	await flushPromises();

	expect(api.post).toHaveBeenCalledWith('/users/register/pending', {
		pending: PENDING_TOKEN,
		password: 'n3w',
	});

	expect(wrapper.find('.account-registered').text())
		.toBe('Your new account is open with eve@proton.me. Sign in to it.');
});
