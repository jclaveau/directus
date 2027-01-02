import { useAppStore } from '@directus/stores';
import { createTestingPinia } from '@pinia/testing';
import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, expect, test, vi } from 'vitest';
import { createMemoryHistory, createRouter } from 'vue-router';

vi.mock('@/api', () => ({ default: { post: vi.fn() } }));
vi.mock('@/auth', () => ({ logout: vi.fn() }));

import api from '@/api';
import VButton from '@/components/v-button.vue';
import VInput from '@/components/v-input.vue';
import { i18n } from '@/lang';
import VerifyAddress from './verify-address.vue';

async function mountVerify(authenticated: boolean) {
	const testRouter = createRouter({
		history: createMemoryHistory(),
		routes: ['/login', '/verify-email', '/address-proof'].map((routePath) => {
			return { path: routePath, component: { template: '<div />' } };
		}),
	});

	await testRouter.push('/verify-email?token=a.b.c');

	const testPinia = createTestingPinia({
		createSpy: vi.fn,
		initialState: {
			serverStore: {
				auth: { providers: [{ name: 'email', protocol: 'password' }] },
			},
		},
	});

	useAppStore(testPinia).authenticated = authenticated;

	const wrapper = mount(VerifyAddress, {
		props: { token: 'a.b.c' },
		global: {
			plugins: [i18n, testRouter, testPinia],
			components: {
				VButton,
				VInput,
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
	vi.mocked(api.post).mockReset();
});

test('the account\'s own session verifies at once', async () => {
	vi.mocked(api.post).mockResolvedValue({});
	const { wrapper } = await mountVerify(true);

	expect(api.post).toHaveBeenCalledWith('/users/emails/verify', {
		token: 'a.b.c',
	});

	expect(wrapper.emitted('verified')).toHaveLength(1);
});

test('without a session it asks the account\'s login (185 A)', async () => {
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

	const { wrapper } = await mountVerify(false);

	expect(wrapper.find('.refusal').exists()).toBe(false);

	expect(wrapper.find('.intro').text())
		.toBe('Log in to your account to verify this email address.');

	await wrapper.find('.account-password input').setValue('p4ss');
	await wrapper.find('.account-login').trigger('submit');
	await flushPromises();

	expect(api.post).toHaveBeenLastCalledWith('/users/emails/verify', {
		token: 'a.b.c',
		password: 'p4ss',
	});

	expect(wrapper.emitted('verified')).toHaveLength(1);
});

test('a TFA account verifies with its OTP and password (462 A)', async () => {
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
		.mockRejectedValueOnce({
			response: {
				data: {
					errors: [{
						message: 'Invalid user OTP.',
						extensions: { code: 'INVALID_OTP' },
					}],
				},
			},
		})
		.mockResolvedValueOnce({});

	const { wrapper } = await mountVerify(false);

	await wrapper.find('.account-password input').setValue('p4ss');
	await wrapper.find('.account-login').trigger('submit');
	await flushPromises();

	expect(wrapper.find('.refusal').exists()).toBe(false);

	await wrapper.find('.account-otp input').setValue('123456');
	await wrapper.find('.account-login').trigger('submit');
	await flushPromises();

	expect(vi.mocked(api.post).mock.calls).toStrictEqual([
		['/users/emails/verify', { token: 'a.b.c' }],
		['/users/emails/verify', { token: 'a.b.c', password: 'p4ss' }],
		['/users/emails/verify', {
			token: 'a.b.c',
			password: 'p4ss',
			otp: '123456',
		}],
	]);

	expect(wrapper.emitted('verified')).toHaveLength(1);
});

test('a login comes back to the link', async () => {
	vi.mocked(api.post).mockRejectedValue({
		response: {
			data: {
				errors: [{
					message: 'Log in to this account with Google first.',
					extensions: {
						code: 'ACCOUNT_LOGIN_REQUIRED',
						providers: ['google'],
					},
				}],
			},
		},
	});

	const { wrapper, testRouter } = await mountVerify(false);

	expect(wrapper.find('.account-password').exists()).toBe(false);

	await wrapper.find('.open-login button').trigger('click');
	await flushPromises();

	expect(testRouter.currentRoute.value.query)
		.toEqual({ redirect: '/verify-email?token=a.b.c' });
});

test('an address held by another account opens its page', async () => {
	vi.mocked(api.post).mockRejectedValue({
		response: {
			data: {
				errors: [{
					message: 'eve@proton.me is on another account.',
					extensions: {
						code: 'ADDRESS_ON_OTHER_ACCOUNT',
						proof: 'x.y.z',
					},
				}],
			},
		},
	});

	const { testRouter } = await mountVerify(true);

	expect(testRouter.currentRoute.value.fullPath)
		.toBe('/address-proof#proof=x.y.z');
});
