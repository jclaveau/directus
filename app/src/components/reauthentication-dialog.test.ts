import { createTestingPinia } from '@pinia/testing';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createMemoryHistory, createRouter } from 'vue-router';

vi.mock('@/api', () => ({ default: { get: vi.fn(), post: vi.fn() } }));

import api from '@/api';
import VButton from '@/components/v-button.vue';
import VInput from '@/components/v-input.vue';
import { i18n } from '@/lang';
import {
	requestReauthentication,
	settleReauthentication,
} from '@/utils/reauthentication';
import ReauthenticationDialog from './reauthentication-dialog.vue';

async function mountDialog() {
	const wrapper = mount(ReauthenticationDialog, {
		global: {
			plugins: [
				i18n,
				createRouter({ history: createMemoryHistory(), routes: [] }),
				createTestingPinia({
					createSpy: vi.fn,
					initialState: {
						serverStore: {
							auth: {
								providers: [
									{ name: 'google', protocol: 'openid' },
									{ name: 'discord', protocol: 'oauth2' },
									{ name: 'email', protocol: 'password' },
								],
							},
						},
					},
				}),
			],
			components: {
				VButton,
				VInput,
				VDialog: {
					props: ['modelValue'],
					template: '<div v-if="modelValue"><slot /></div>',
				},
				VCard: { template: '<div><slot /></div>' },
				VCardTitle: { template: '<div><slot /></div>' },
				VCardText: { template: '<div><slot /></div>' },
				VCardActions: { template: '<div><slot /></div>' },
			},
			directives: { focus: {}, tooltip: {} },
			stubs: { VIcon: true, VProgressCircular: true },
		},
	});

	const givenProof = requestReauthentication();
	await flushPromises();

	return { wrapper, givenProof };
}

enableAutoUnmount(afterEach);

beforeEach(() => {
	vi.mocked(api.get).mockResolvedValue({
		data: { data: { identities: [{ kind: 'google' }] } },
	});
});

afterEach(() => {
	settleReauthentication(false);
	vi.mocked(api.get).mockReset();
	vi.mocked(api.post).mockReset();
	vi.restoreAllMocks();
});

test('a typed password proves the session (188 A)', async () => {
	vi.mocked(api.post).mockResolvedValue({});
	const { wrapper, givenProof } = await mountDialog();

	await wrapper.find('input[type="password"]').setValue('ada-password');
	await wrapper.find('.submit-password button').trigger('click');

	await expect(givenProof).resolves.toBe(true);

	expect(vi.mocked(api.post).mock.calls).toStrictEqual([
		['/auth/reauthenticate', { password: 'ada-password' }],
	]);
});

test('an account with TFA is asked its OTP too (453 A)', async () => {
	vi.mocked(api.post)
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

	const { wrapper, givenProof } = await mountDialog();

	expect(wrapper.find('.otp-proof').exists()).toBe(false);

	await wrapper.find('input[type="password"]').setValue('ada-password');
	await wrapper.find('.submit-password button').trigger('click');
	await flushPromises();

	expect(wrapper.find('.proof-refusal').exists()).toBe(false);

	expect(wrapper.find('.otp-proof input').attributes('placeholder'))
		.toBe('One-Time Password');

	await wrapper.find('.otp-proof input').setValue('123456');
	await wrapper.find('.submit-password button').trigger('click');

	await expect(givenProof).resolves.toBe(true);

	expect(vi.mocked(api.post).mock.calls).toStrictEqual([
		['/auth/reauthenticate', { password: 'ada-password' }],
		['/auth/reauthenticate', { password: 'ada-password', otp: '123456' }],
	]);
});

test('a wrong OTP is told once the OTP is asked (453 A)', async () => {
	const otpRefusal = {
		response: {
			data: {
				errors: [{
					message: 'Invalid user OTP.',
					extensions: { code: 'INVALID_OTP' },
				}],
			},
		},
	};

	vi.mocked(api.post)
		.mockRejectedValueOnce(otpRefusal)
		.mockRejectedValueOnce(otpRefusal);

	const { wrapper } = await mountDialog();

	await wrapper.find('input[type="password"]').setValue('ada-password');
	await wrapper.find('.submit-password button').trigger('click');
	await flushPromises();
	await wrapper.find('.otp-proof input').setValue('000000');
	await wrapper.find('.submit-password button').trigger('click');
	await flushPromises();

	expect(wrapper.find('.proof-refusal').text())
		.toBe('Wrong one-time password');
});

test('a wrong password is told and asked again (188 A)', async () => {
	vi.mocked(api.post).mockRejectedValue({
		response: {
			data: {
				errors: [{
					message: 'Invalid user credentials.',
					extensions: { code: 'INVALID_CREDENTIALS' },
				}],
			},
		},
	});

	const { wrapper } = await mountDialog();

	await wrapper.find('input[type="password"]').setValue('not-ada-password');
	await wrapper.find('.submit-password button').trigger('click');
	await flushPromises();

	expect(wrapper.find('.proof-refusal').text())
		.toBe('Wrong username or password');
});

test('an SSO proof opens the providers of the account only (160 A)', async () => {
	const openedWindow = vi.spyOn(window, 'open').mockReturnValue({} as Window);
	const { wrapper } = await mountDialog();

	expect(wrapper.findAll('.provider-proof').map((button) => button.text()))
		.toStrictEqual(['Log In with Google']);

	await wrapper.find('.provider-proof button').trigger('click');

	expect(openedWindow.mock.calls).toStrictEqual([[
		'http://localhost:3000/auth/reauthenticate/google'
			+ '?redirect=%2Fadmin%2Freauthenticated',
		'directus-reauthentication',
		'popup',
	]]);
});

test('a blocked popup is told (188 A)', async () => {
	vi.spyOn(window, 'open').mockReturnValue(null);
	const { wrapper } = await mountDialog();

	await wrapper.find('.provider-proof button').trigger('click');

	expect(wrapper.find('.proof-refusal').text()).toBe('Your browser blocked'
		+ ' the login window. Allow pop-ups for this site, then try again.');
});

test('the popup\'s proof settles the dialog (188 A)', async () => {
	const { givenProof } = await mountDialog();
	const popupChannel = new BroadcastChannel('directus-reauthentication');

	popupChannel.postMessage({ refusalCode: null });

	await expect(givenProof).resolves.toBe(true);
	popupChannel.close();
});

test('a cancel leaves the write refused (188 A)', async () => {
	const { wrapper, givenProof } = await mountDialog();

	await wrapper.find('.cancel-proof button').trigger('click');

	await expect(givenProof).resolves.toBe(false);
});

test('an account without a password is asked to set one first (13 A)', async () => {
	vi.mocked(api.get).mockResolvedValue({
		data: {
			data: {
				identities: [{ kind: 'google' }],
				password: null,
				contact_email: 'ada@example.com',
			},
		},
	});

	vi.mocked(api.post).mockResolvedValue({});
	const { wrapper } = await mountDialog();

	expect(vi.mocked(api.get).mock.calls).toStrictEqual([[
		'/users/me',
		{ params: { fields: ['identities.kind', 'password', 'contact_email'] } },
	]]);

	expect(wrapper.find('input[type="password"]').exists()).toBe(false);
	expect(wrapper.find('.submit-password').exists()).toBe(false);

	expect(wrapper.find('.password-missing').text())
		.toBe('For your security, set a password first');

	await wrapper.find('.request-password button').trigger('click');
	await flushPromises();

	expect(vi.mocked(api.post).mock.calls).toStrictEqual([
		['/auth/password/request', { email: 'ada@example.com' }],
	]);

	expect(wrapper.find('.password-request-sent').text()).toBe('If you have'
		+ ' an account, we\'ve sent you a secure link to reset your password');
});

test(
	'an OAuth2 identity, which never proves, offers no login (14 A)',
	async () => {
		vi.mocked(api.get).mockResolvedValue({
			data: {
				data: {
					identities: [{ kind: 'discord' }],
					password: null,
					contact_email: 'ada@example.com',
				},
			},
		});

		const { wrapper } = await mountDialog();

		expect(wrapper.findAll('.provider-proof')).toStrictEqual([]);

		expect(wrapper.find('.request-password').text())
			.toBe('Mail me a link to set it');
	},
);
