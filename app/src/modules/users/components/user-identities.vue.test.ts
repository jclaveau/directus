import { createTestingPinia } from '@pinia/testing';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createMemoryHistory, createRouter } from 'vue-router';
import { i18n } from '@/lang';

vi.mock('@/api', () => {
	return {
		default: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
	};
});

vi.mock('@/utils/unexpected-error', () => {
	return { unexpectedError: vi.fn() };
});

vi.mock('@/utils/notify', () => {
	return { notify: vi.fn() };
});

import api from '@/api';
import VButton from '@/components/v-button.vue';
import VChip from '@/components/v-chip.vue';
import VDivider from '@/components/v-divider.vue';
import VIcon from '@/components/v-icon/v-icon.vue';
import VInput from '@/components/v-input.vue';
import { useUserStore } from '@/stores/user';
import { notify } from '@/utils/notify';
import {
	pendingProof,
	settleReauthentication,
} from '@/utils/reauthentication';
import { unexpectedError } from '@/utils/unexpected-error';
import UserIdentities from './user-identities.vue';

enableAutoUnmount(afterEach);

async function mountIdentities(
	providers: Record<string, unknown>[],
	currentUser: Record<string, unknown> | null = null,
	pagePath = '/',
	serverInfo: Record<string, unknown> = { userIdentityDeleteAllowed: true },
) {
	const testRouter = createRouter({
		history: createMemoryHistory(),
		routes: [
			{ path: '/', component: { template: '<div />' } },
			{ path: '/address-proof', component: { template: '<div />' } },
		],
	});

	await testRouter.push(pagePath);

	const wrapper = mount(UserIdentities, {
		global: {
			plugins: [
				i18n,
				testRouter,
				createTestingPinia({
					createSpy: vi.fn,
					initialState: {
						serverStore: {
							info: serverInfo,
							auth: { providers },
						},
						userStore: { currentUser },
					},
				}),
			],
			directives: {
				focus: {},
				tooltip: {
					mounted: (el: any, binding: any) => {
						return el.setAttribute('title', binding.value);
					},
				},
			},
			components: {
				VButton,
				VChip,
				VDivider,
				VIcon,
				VInput,
				VNotice: { template: '<div class="v-notice"><slot /></div>' },
				VDialog: {
					props: ['modelValue'],
					template: '<div v-if="modelValue" class="v-dialog"><slot /></div>',
				},
				VCard: { template: '<div class="v-card"><slot /></div>' },
				VCardTitle: { template: '<div class="v-card-title"><slot /></div>' },
				VCardText: { template: '<div class="v-card-text"><slot /></div>' },
				VCardActions: {
					template: '<div class="v-card-actions"><slot /></div>',
				},
			},
			stubs: { VProgressCircular: true },
		},
	});

	await flushPromises();

	return { wrapper, testRouter };
}

beforeEach(() => {
	vi.mocked(api.get).mockReset();
	vi.mocked(api.post).mockReset();
	vi.mocked(api.patch).mockReset();
	vi.mocked(api.delete).mockReset();
	vi.mocked(unexpectedError).mockReset();
	vi.mocked(notify).mockReset();
	window.history.replaceState({}, '', '/admin/users/me');

	vi.mocked(api.get).mockResolvedValue({
		data: {
			data: {
				emails: [
					{
						id: 'work-email',
						address: 'ada@example.com',
						contact: false,
						date_created: '2026-01-01T00:00:00.000Z',
					},
					{
						id: 'home-email',
						address: 'ada@proton.me',
						contact: false,
						date_created: '2026-02-01T00:00:00.000Z',
					},
					{
						id: 'typed-email',
						address: 'ada@gmail.com',
						contact: false,
						date_created: '2026-03-01T00:00:00.000Z',
					},
				],
				identities: [
					{
						id: 'github-identity',
						kind: 'github',
						value: null,
						email: 'work-email',
						date_created: '2026-01-01T00:00:00.000Z',
					},
					{
						id: 'home-proof',
						kind: 'mail-link',
						value: 'home-email',
						email: 'home-email',
						date_created: '2026-02-01T00:00:00.000Z',
					},
					{
						id: 'ldap-identity',
						kind: 'ldap',
						value: 'cn=ada',
						email: null,
						date_created: '2026-02-01T00:00:00.000Z',
					},
				],
			},
		},
	});
});

describe('the email list', () => {
	test('reads the emails and identities of the current user', async () => {
		await mountIdentities([]);

		expect(api.get).toHaveBeenCalledWith('/users/me', {
			params: {
				fields: [
					'emails.id',
					'emails.address',
					'emails.contact',
					'emails.date_created',
					'identities.id',
					'identities.kind',
					'identities.value',
					'identities.date_created',
					'identities.email',
				],
			},
		});
	});

	test('lists each address with the identities that proved it', async () => {
		const { wrapper } = await mountIdentities([]);
		const workEmail = wrapper.find('[data-email="work-email"]');
		const homeEmail = wrapper.find('[data-email="home-email"]');
		const typedEmail = wrapper.find('[data-email="typed-email"]');

		expect(workEmail.find('.address').text()).toBe('ada@example.com');
		expect(workEmail.find('.contact').exists()).toBe(true);
		expect(workEmail.find('.verified').exists()).toBe(true);
		expect(workEmail.find('.kind').text()).toBe('GitHub');
		expect(workEmail.find('.value.hidden').text()).toBe('Hidden');

		expect(homeEmail.find('.contact').exists()).toBe(false);
		expect(homeEmail.find('.verified').exists()).toBe(true);
		expect(homeEmail.find('.identity').exists()).toBe(false);
		expect(typedEmail.find('.verified').exists()).toBe(false);
	});

	test('groups the identities without an address (168.1 A)', async () => {
		const { wrapper } = await mountIdentities([]);
		const noAddress = wrapper.find('.no-address');

		expect(noAddress.find('.group-label').text()).toBe('No email address');
		expect(noAddress.find('.kind').text()).toBe('LDAP');
		expect(noAddress.find('.value').text()).toBe('cn=ada');
	});

	test('marks the address flagged contact over the oldest', async () => {
		vi.mocked(api.get).mockResolvedValue({
			data: {
				data: {
					emails: [
						{
							id: 'work-email',
							address: 'ada@example.com',
							contact: false,
							date_created: '2026-01-01T00:00:00.000Z',
						},
						{
							id: 'home-email',
							address: 'ada@proton.me',
							contact: true,
							date_created: '2026-02-01T00:00:00.000Z',
						},
					],
					identities: [],
				},
			},
		});

		const { wrapper } = await mountIdentities([]);

		expect(wrapper.find('[data-email="work-email"] .contact').exists())
			.toBe(false);

		expect(wrapper.find('[data-email="home-email"] .contact').exists())
			.toBe(true);
	});

	test('a failed read shows the error', async () => {
		const readError = new Error('Network Error');
		vi.mocked(api.get).mockRejectedValue(readError);

		await mountIdentities([]);

		expect(unexpectedError).toHaveBeenCalledWith(readError);
	});
});

describe('removing an address or an identity', () => {
	test('deletes an address once it is typed (point 17.2 A)', async () => {
		vi.mocked(api.delete).mockResolvedValue({});
		const { wrapper } = await mountIdentities([]);

		await wrapper.find('[data-email="home-email"] .email .remove button')
			.trigger('click');

		expect(wrapper.find('.remove-confirm p').text())
			.toBe('Type ada@proton.me to remove this address and the logins it'
				+ ' verifies. Sessions they opened are logged out.');

		await wrapper.find('.typed-address input').setValue('ada@proton.me');
		await wrapper.find('.confirm-remove button').trigger('click');
		await flushPromises();

		expect(api.delete).toHaveBeenCalledWith('/users/me/emails/home-email');
		expect(api.get).toHaveBeenCalledTimes(2);
		expect(wrapper.find('.remove-confirm').exists()).toBe(false);
	});

	test('deletes an identity once its provider is typed', async () => {
		vi.mocked(api.delete).mockResolvedValue({});
		const { wrapper } = await mountIdentities([]);

		await wrapper.find('[data-identity="github-identity"] .remove button')
			.trigger('click');

		expect(wrapper.find('.remove-confirm p').text()).toBe(
			'Type GitHub to remove this identity.'
			+ ' Sessions it opened are logged out.',
		);

		await wrapper.find('.typed-address input').setValue('GitHub');
		await wrapper.find('.confirm-remove button').trigger('click');
		await flushPromises();

		expect(api.delete)
			.toHaveBeenCalledWith('/users/me/identities/github-identity');
	});

	test('sends no removal before the address is typed', async () => {
		const { wrapper } = await mountIdentities([]);

		await wrapper.find('[data-email="home-email"] .email .remove button')
			.trigger('click');

		await wrapper.find('.typed-address input').setValue('ada@proton.m');
		await wrapper.find('.confirm-remove button').trigger('click');
		await flushPromises();

		expect(wrapper.find('.confirm-remove button').attributes('disabled'))
			.toBe('');

		expect(api.delete).not.toHaveBeenCalled();
	});

	test('a refused removal shows the api error', async () => {
		const removalError = new Error('Network Error');
		vi.mocked(api.delete).mockRejectedValue(removalError);
		const { wrapper } = await mountIdentities([]);

		await wrapper.find('[data-email="home-email"] .email .remove button')
			.trigger('click');

		await wrapper.find('.typed-address input').setValue('ada@proton.me');
		await wrapper.find('.confirm-remove button').trigger('click');
		await flushPromises();

		expect(unexpectedError).toHaveBeenCalledWith(removalError);
		expect(api.get).toHaveBeenCalledTimes(1);
	});

	test('shows none on a login the api lets no user delete (46 B)', async () => {
		const { wrapper } = await mountIdentities([], null, '/', {
			userIdentityDeleteAllowed: false,
		});

		expect(wrapper.find('[data-identity="github-identity"]').exists())
			.toBe(true);

		expect(wrapper.find('[data-identity="github-identity"] .remove').exists())
			.toBe(false);

		expect(wrapper.find('[data-email="home-email"] .email .remove').exists())
			.toBe(true);
	});

	test('shows one to an administrator the api lets delete (432 A)', async () => {
		const { wrapper } = await mountIdentities([], { admin_access: true }, '/', {
			userIdentityDeleteAllowed: false,
		});

		expect(wrapper.find('[data-identity="github-identity"] .remove').exists())
			.toBe(true);
	});

	test('shows one when the server info holds no flag (46 B)', async () => {
		const { wrapper } = await mountIdentities([], null, '/', {});

		expect(wrapper.find('[data-identity="github-identity"] .remove').exists())
			.toBe(true);
	});

	test('shows no remove button on the contact address', async () => {
		const { wrapper } = await mountIdentities([]);

		expect(wrapper.find('[data-email="work-email"] .email .remove').exists())
			.toBe(false);
	});

	test('shows none on the only login of an account without address', async () => {
		vi.mocked(api.get).mockResolvedValue({
			data: {
				data: {
					emails: [],
					identities: [
						{
							id: 'ldap-identity',
							kind: 'ldap',
							value: 'cn=ada',
							email: null,
							date_created: '2026-02-01T00:00:00.000Z',
						},
					],
				},
			},
		});

		const { wrapper } = await mountIdentities([]);

		expect(wrapper.find('[data-identity="ldap-identity"]').exists())
			.toBe(true);

		expect(wrapper.find('.remove').exists()).toBe(false);
	});
});

describe('linking a provider', () => {
	test('links each oauth2, openid and saml provider', async () => {
		const { wrapper } = await mountIdentities([
			{ name: 'github', protocol: 'oauth2', label: 'GitHub', icon: 'github' },
			{ name: 'keycloak', protocol: 'openid' },
			{ name: 'okta', protocol: 'saml' },
			{ name: 'ldap', protocol: 'ldap' },
		]);

		expect(wrapper.findAll('.link-provider a')
			.map((linkButton) => linkButton.attributes('href')))
			.toEqual([
				'http://localhost:3000/users/me/identities/github'
				+ '?redirect=http%3A%2F%2Flocalhost%3A3000%2Fadmin%2Fusers%2Fme',
				'http://localhost:3000/users/me/identities/keycloak'
				+ '?redirect=http%3A%2F%2Flocalhost%3A3000%2Fadmin%2Fusers%2Fme',
				'http://localhost:3000/users/me/identities/okta'
				+ '?redirect=http%3A%2F%2Flocalhost%3A3000%2Fadmin%2Fusers%2Fme',
			]);

		expect(wrapper.find('.link-provider .content').text()).toContain('Link GitHub');
	});

	test('links back without an earlier return\'s reason or address', async () => {
		window.history.replaceState(
			{},
			'',
			'/admin/users/me?reason=ADDRESS_NOT_PROVIDED&verify_address=ada%40gmail.com',
		);

		const { wrapper } = await mountIdentities([
			{ name: 'github', protocol: 'oauth2' },
		]);

		expect(wrapper.find('.link-provider a').attributes('href')).toBe(
			'http://localhost:3000/users/me/identities/github'
			+ '?redirect=http%3A%2F%2Flocalhost%3A3000%2Fadmin%2Fusers%2Fme',
		);
	});

	test('shows no link button without a linking provider', async () => {
		const { wrapper } = await mountIdentities([]);

		expect(wrapper.find('.link-provider').exists()).toBe(false);
		expect(wrapper.find('.link-ldap').exists()).toBe(false);
	});

	test('a refused link shows its reason', async () => {
		const { wrapper } = await mountIdentities(
			[],
			null,
			'/?reason=ADDRESS_NOT_PROVIDED',
		);

		expect(wrapper.find('.link-refusal').text()).toBe(
			'This provider sent no email address. Add one there and verify it,'
			+ ' then sign in again.',
		);
	});

	test('a link refused for a stale proof asks the proof (3 A)', async () => {
		await mountIdentities([], null, '/?reason=REAUTHENTICATION_REQUIRED');

		expect(pendingProof.value).toBeInstanceOf(Promise);

		settleReauthentication(false);
	});

	test('the proof given, the page drops the refusal (3 A)', async () => {
		const { testRouter } = await mountIdentities(
			[],
			null,
			'/?reason=REAUTHENTICATION_REQUIRED',
		);

		settleReauthentication(true);
		await flushPromises();

		expect(testRouter.currentRoute.value.fullPath).toBe('/');
	});

	test('links an LDAP identity through its form (point 17.1 A)', async () => {
		vi.mocked(api.post)
			.mockResolvedValue({ data: { data: { id: 'ldap-identity' } } });

		const { wrapper } = await mountIdentities([
			{ name: 'ldap', protocol: 'ldap' },
		]);

		await wrapper.find('.link-ldap button').trigger('click');
		await wrapper.find('.ldap-identifier input').setValue('ada');
		await wrapper.find('.ldap-password input').setValue('p4ss');
		await wrapper.find('.ldap-link').trigger('submit');
		await flushPromises();

		expect(api.post).toHaveBeenCalledWith('/users/me/identities/ldap', {
			identifier: 'ada',
			password: 'p4ss',
		});

		expect(api.get).toHaveBeenCalledTimes(2);
		expect(wrapper.find('.ldap-link').exists()).toBe(false);
	});

	test('an LDAP address held elsewhere opens its page (173.1 A)', async () => {
		vi.mocked(api.post).mockRejectedValue({
			response: {
				data: {
					errors: [{
						message: 'ada@proton.me is on another account.',
						extensions: {
							code: 'ADDRESS_ON_OTHER_ACCOUNT',
							proof: 'a.b.c',
						},
					}],
				},
			},
		});

		const { wrapper, testRouter } = await mountIdentities([
			{ name: 'ldap', protocol: 'ldap' },
		]);

		await wrapper.find('.link-ldap button').trigger('click');
		await wrapper.find('.ldap-link').trigger('submit');
		await flushPromises();

		expect(testRouter.currentRoute.value.fullPath)
			.toBe('/address-proof#proof=a.b.c');

		expect(unexpectedError).not.toHaveBeenCalled();
	});

	test('a refused LDAP link shows the api error', async () => {
		const linkError = new Error('Network Error');
		vi.mocked(api.post).mockRejectedValue(linkError);

		const { wrapper } = await mountIdentities([
			{ name: 'ldap', protocol: 'ldap' },
		]);

		await wrapper.find('.link-ldap button').trigger('click');
		await wrapper.find('.ldap-link').trigger('submit');
		await flushPromises();

		expect(unexpectedError).toHaveBeenCalledWith(linkError);
		expect(wrapper.find('.ldap-link').exists()).toBe(true);
	});
});

describe('verifying an address (ruling 7 A, 225 B, 227 A)', () => {
	test('only an unverified address has the button', async () => {
		const { wrapper } = await mountIdentities([]);

		expect(wrapper.find('[data-email="work-email"] .verify').exists())
			.toBe(false);

		expect(wrapper.find('[data-email="typed-email"] .verify').text())
			.toBe('Verify Address');
	});

	test('the button opens the dialog, asking the address\'s providers', async () => {
		const { wrapper } = await mountIdentities([]);
		vi.mocked(api.get).mockResolvedValueOnce({ data: { data: [] } });

		await wrapper.find('[data-email="typed-email"] .verify button')
			.trigger('click');

		await flushPromises();

		expect(api.get).toHaveBeenLastCalledWith('/users/me/emails/proving-providers', {
			params: { address: 'ada@gmail.com' },
		});

		expect(wrapper.find('.verification .v-card-title').text())
			.toBe('Verify ada@gmail.com');

		expect(wrapper.find('.verification-or').exists()).toBe(false);
		expect(api.post).not.toHaveBeenCalled();
	});

	test('offers the providers proving the address, as read', async () => {
		const { wrapper } = await mountIdentities([
			{ name: 'google', protocol: 'openid', label: 'Google', icon: 'google' },
			{ name: 'github', protocol: 'oauth2' },
			{ name: 'ldap', protocol: 'ldap' },
		]);

		vi.mocked(api.get).mockResolvedValueOnce({
			data: { data: ['github', 'google', 'ldap'] },
		});

		await wrapper.find('[data-email="typed-email"] .verify button')
			.trigger('click');

		await flushPromises();

		expect(wrapper.find('.verification-or').text()).toBe('Or');

		expect(wrapper.findAll('.verify-with-provider a')
			.map((providerButton) => providerButton.attributes('href')))
			.toEqual([
				'http://localhost:3000/users/me/identities/github'
				+ '?redirect=http%3A%2F%2Flocalhost%3A3000%2Fadmin%2Fusers%2Fme'
				+ '%3Fverify_address%3Dada%2540gmail.com',
				'http://localhost:3000/users/me/identities/google'
				+ '?redirect=http%3A%2F%2Flocalhost%3A3000%2Fadmin%2Fusers%2Fme'
				+ '%3Fverify_address%3Dada%2540gmail.com',
			]);

		expect(wrapper.find('.verify-with-provider .content').text())
			.toBe('Verify with GitHub');
	});

	test('a return leaving the address unverified names it (227 A)', async () => {
		const { wrapper } = await mountIdentities(
			[],
			null,
			'/?verify_address=ada%40gmail.com',
		);

		expect(wrapper.findAll('.v-notice').map((notice) => notice.text()))
			.toEqual([
				'"ada@gmail.com" is still unverified: the account you signed in'
				+ ' with uses another address.',
			]);
	});

	test('a refused provider read shows the api error, the mail stays', async () => {
		const readError = new Error('Service unavailable');
		const { wrapper } = await mountIdentities([]);
		vi.mocked(api.get).mockRejectedValueOnce(readError);

		await wrapper.find('[data-email="typed-email"] .verify button')
			.trigger('click');

		await flushPromises();

		expect(unexpectedError).toHaveBeenCalledWith(readError);
		expect(wrapper.find('.send-verification').exists()).toBe(true);
	});

	test('the dialog mails the address its link and closes', async () => {
		vi.mocked(api.post).mockResolvedValue({});
		const { wrapper } = await mountIdentities([]);
		vi.mocked(api.get).mockResolvedValueOnce({ data: { data: [] } });

		await wrapper.find('[data-email="typed-email"] .verify button')
			.trigger('click');

		await flushPromises();
		await wrapper.find('.send-verification button').trigger('click');
		await flushPromises();

		expect(api.post).toHaveBeenCalledWith('/users/me/emails', {
			address: 'ada@gmail.com',
		});

		expect(notify).toHaveBeenCalledWith({
			title: 'A verification mail was sent to ada@gmail.com',
		});

		expect(wrapper.find('.verification').exists()).toBe(false);
	});

	test('cancel closes the dialog', async () => {
		const { wrapper } = await mountIdentities([]);
		vi.mocked(api.get).mockResolvedValueOnce({ data: { data: [] } });

		await wrapper.find('[data-email="typed-email"] .verify button')
			.trigger('click');

		await flushPromises();
		await wrapper.find('.verification .v-card-actions button').trigger('click');

		expect(wrapper.find('.verification').exists()).toBe(false);
	});

	test('a refused verification shows the api error', async () => {
		const verifyError = new Error('Too many requests');
		vi.mocked(api.post).mockRejectedValue(verifyError);
		const { wrapper } = await mountIdentities([]);
		vi.mocked(api.get).mockResolvedValueOnce({ data: { data: [] } });

		await wrapper.find('[data-email="typed-email"] .verify button')
			.trigger('click');

		await flushPromises();
		await wrapper.find('.send-verification button').trigger('click');
		await flushPromises();

		expect(unexpectedError).toHaveBeenCalledWith(verifyError);
		expect(notify).not.toHaveBeenCalled();
		expect(wrapper.find('.verification').exists()).toBe(true);
	});
});

describe('adding an address (179.1 A)', () => {
	test('mails its link and lists nothing yet', async () => {
		vi.mocked(api.post).mockResolvedValue({});
		const { wrapper } = await mountIdentities([]);

		await wrapper.find('.add-email button').trigger('click');
		await wrapper.find('.added-email input').setValue('ada2@example.com');
		await wrapper.find('.email-add').trigger('submit');
		await flushPromises();

		expect(api.post).toHaveBeenCalledWith('/users/me/emails', {
			address: 'ada2@example.com',
		});

		expect(notify).toHaveBeenCalledWith({
			title: 'A verification mail was sent to ada2@example.com',
		});

		expect(wrapper.find('.email-add').exists()).toBe(false);
	});

	test('a refused add shows the api error', async () => {
		const addError = new Error('Network Error');
		vi.mocked(api.post).mockRejectedValue(addError);
		const { wrapper } = await mountIdentities([]);

		await wrapper.find('.add-email button').trigger('click');
		await wrapper.find('.email-add').trigger('submit');
		await flushPromises();

		expect(unexpectedError).toHaveBeenCalledWith(addError);
		expect(wrapper.find('.email-add').exists()).toBe(true);
	});

	test('coming back to the tab shows what the link verified', async () => {
		await mountIdentities([]);

		document.dispatchEvent(new Event('visibilitychange'));
		await flushPromises();

		expect(api.get).toHaveBeenCalledTimes(2);
		expect(useUserStore().hydrate).not.toHaveBeenCalled();
	});
});

describe('an account left without an address (175 A)', () => {
	beforeEach(() => {
		vi.mocked(api.get)
			.mockResolvedValue({ data: { data: { emails: [], identities: [] } } });
	});

	test('keeps its notice and its add form open', async () => {
		vi.mocked(api.post).mockResolvedValue({});

		const { wrapper } = await mountIdentities(
			[],
			{ id: 'eve', emails: [], identities: [] },
		);

		expect(wrapper.find('.address-missing strong').text())
			.toBe('This account has no email address left');

		expect(wrapper.findAll('.email-add .v-button')).toHaveLength(1);

		await wrapper.find('.added-email input').setValue('eve2@proton.me');
		await wrapper.find('.email-add').trigger('submit');
		await flushPromises();

		expect(wrapper.find('.address-missing').exists()).toBe(true);
		expect(wrapper.find('.email-add').exists()).toBe(true);
	});

	test('coming back to the tab reads the account again', async () => {
		await mountIdentities([], { id: 'eve', emails: [], identities: [] });

		document.dispatchEvent(new Event('visibilitychange'));
		await flushPromises();

		expect(useUserStore().hydrate).toHaveBeenCalledTimes(1);
	});
});

describe('setting the contact address (point 25.3 A)', () => {
	test('flags a verified address contact', async () => {
		vi.mocked(api.patch).mockResolvedValue({});
		const { wrapper } = await mountIdentities([]);

		expect(wrapper.find('[data-email="work-email"] .set-contact').exists())
			.toBe(false);

		expect(wrapper.find('[data-email="typed-email"] .set-contact').exists())
			.toBe(false);

		await wrapper.find('[data-email="home-email"] .set-contact button')
			.trigger('click');

		await flushPromises();

		expect(api.patch).toHaveBeenCalledWith(
			'/users/me/emails/home-email',
			{ contact: true },
		);

		expect(api.get).toHaveBeenCalledTimes(2);
	});

	test('the account read again asks the TFA it waited for (333 A)', async () => {
		vi.mocked(api.patch).mockResolvedValue({});

		const { wrapper } = await mountIdentities([], {
			id: 'eve',
			enforce_tfa: true,
			emails: [
				{ id: 'home-email', contact: false },
				{ id: 'lost-email', contact: true },
			],
			identities: [{ id: 'home-link', email: 'home-email' }],
		});

		expect(useUserStore().hydrate).not.toHaveBeenCalled();

		await wrapper.find('[data-email="home-email"] .set-contact button')
			.trigger('click');

		await flushPromises();

		expect(useUserStore().hydrate).toHaveBeenCalledTimes(1);

		// The contact address was verified from its mail, in another tab
		document.dispatchEvent(new Event('visibilitychange'));
		await flushPromises();

		expect(useUserStore().hydrate).toHaveBeenCalledTimes(2);
	});

	test('a refused flag shows the api error', async () => {
		const patchError = new Error('Network Error');
		vi.mocked(api.patch).mockRejectedValue(patchError);
		const { wrapper } = await mountIdentities([]);

		await wrapper.find('[data-email="home-email"] .set-contact button')
			.trigger('click');

		await flushPromises();

		expect(unexpectedError).toHaveBeenCalledWith(patchError);
	});
});
