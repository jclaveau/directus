import { createTestingPinia } from '@pinia/testing';
import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, describe, expect, test, vi } from 'vitest';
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
import VIcon from '@/components/v-icon/v-icon.vue';
import VInput from '@/components/v-input.vue';
import { notify } from '@/utils/notify';
import { unexpectedError } from '@/utils/unexpected-error';
import UserIdentities from './user-identities.vue';

function mountIdentities(providers: Record<string, unknown>[]) {
	return mount(UserIdentities, {
		global: {
			plugins: [
				i18n,
				createRouter({
					history: createMemoryHistory(),
					routes: [{ path: '/', component: { template: '<div />' } }],
				}),
				createTestingPinia({
					createSpy: vi.fn,
					initialState: {
						serverStore: {
							auth: { providers, disableDefault: false },
						},
					},
				}),
			],
			directives: {
				tooltip: {
					mounted: (el: any, binding: any) => {
						return el.setAttribute('title', binding.value);
					},
				},
			},
			components: { VButton, VChip, VIcon, VInput },
		},
	});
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
				identities: [
					{
						id: 'email-identity',
						kind: 'email',
						value: 'ada@example.com',
						verified: true,
						primary: false,
						date_created: '2026-01-01T00:00:00.000Z',
					},
					{
						id: 'github-identity',
						kind: 'github',
						value: null,
						provider_email: 'ada@github.example',
						verified: false,
						primary: false,
						date_created: '2026-02-01T00:00:00.000Z',
					},
				],
			},
		},
	});
});

describe('the identity list', () => {
	test('reads the identities of the current user', async () => {
		mountIdentities([]);
		await flushPromises();

		expect(api.get).toHaveBeenCalledWith('/users/me', {
			params: {
				fields: [
					'identities.id',
					'identities.kind',
					'identities.value',
					'identities.provider_email',
					'identities.verified',
					'identities.primary',
					'identities.date_created',
				],
			},
		});
	});

	test('shows an email value and hides an SSO value', async () => {
		const wrapper = mountIdentities([]);
		await flushPromises();

		const emailRow = wrapper.find('[data-identity="email-identity"]');
		const githubRow = wrapper.find('[data-identity="github-identity"]');

		expect(emailRow.find('.kind').text()).toBe('Email');
		expect(emailRow.find('.value').text()).toBe('ada@example.com');
		expect(emailRow.find('.primary').exists()).toBe(true);
		expect(emailRow.find('.verified').exists()).toBe(true);
		expect(githubRow.find('.kind').text()).toBe('GitHub');
		expect(githubRow.find('.value.hidden').text()).toBe('Hidden');
		expect(githubRow.find('.primary').exists()).toBe(false);
		expect(githubRow.find('.verified').exists()).toBe(false);
	});

	test('marks the identity flagged primary over the oldest', async () => {
		vi.mocked(api.get).mockReset();

		vi.mocked(api.get).mockResolvedValue({
			data: {
				data: {
					identities: [
						{
							id: 'email-identity',
							kind: 'email',
							value: 'ada@example.com',
							verified: true,
							primary: false,
							date_created: '2026-01-01T00:00:00.000Z',
						},
						{
							id: 'github-identity',
							kind: 'github',
							value: null,
							verified: false,
							primary: true,
							date_created: '2026-02-01T00:00:00.000Z',
						},
					],
				},
			},
		});

		const wrapper = mountIdentities([]);
		await flushPromises();

		expect(wrapper.find('[data-identity="email-identity"] .primary').exists())
			.toBe(false);

		expect(wrapper.find('[data-identity="github-identity"] .primary').exists())
			.toBe(true);
	});

	test('a failed read shows the error', async () => {
		const readError = new Error('Network Error');
		vi.mocked(api.get).mockReset();
		vi.mocked(api.get).mockRejectedValue(readError);

		mountIdentities([]);
		await flushPromises();

		expect(unexpectedError).toHaveBeenCalledWith(readError);
	});
});

describe('removing an identity', () => {
	test('deletes it once its address is typed (point 17.2 A)', async () => {
		vi.mocked(api.delete).mockResolvedValue({});
		const wrapper = mountIdentities([]);
		await flushPromises();

		await wrapper.find('[data-identity="github-identity"] .remove button')
			.trigger('click');

		expect(wrapper.find('.remove-confirm p').text()).toBe(
			'Type ada@github.example to remove this identity.'
			+ ' Sessions it opened are logged out.',
		);

		await wrapper.find('.typed-address input').setValue('ada@github.example');
		await wrapper.find('.confirm-remove button').trigger('click');
		await flushPromises();

		expect(api.delete)
			.toHaveBeenCalledWith('/users/me/identities/github-identity');

		expect(api.get).toHaveBeenCalledTimes(2);
		expect(wrapper.find('.remove-confirm').exists()).toBe(false);
		expect(unexpectedError).not.toHaveBeenCalled();
	});

	test('sends no removal before the address is typed', async () => {
		const wrapper = mountIdentities([]);
		await flushPromises();

		await wrapper.find('[data-identity="email-identity"] .remove button')
			.trigger('click');

		await wrapper.find('.typed-address input').setValue('ada@example.co');
		await wrapper.find('.confirm-remove button').trigger('click');
		await flushPromises();

		expect(wrapper.find('.confirm-remove button').attributes('disabled'))
			.toBe('');

		expect(api.delete).not.toHaveBeenCalled();
	});

	test('a refused removal shows the api error', async () => {
		const removalError = new Error('Network Error');

		vi.mocked(api.delete).mockRejectedValue(removalError);
		const wrapper = mountIdentities([]);
		await flushPromises();

		await wrapper.find('[data-identity="email-identity"] .remove button')
			.trigger('click');

		await wrapper.find('.typed-address input').setValue('ada@example.com');
		await wrapper.find('.confirm-remove button').trigger('click');
		await flushPromises();

		expect(unexpectedError).toHaveBeenCalledWith(removalError);
		expect(api.get).toHaveBeenCalledTimes(1);
	});

	test('shows no remove button on the last identity', async () => {
		vi.mocked(api.get).mockReset();

		vi.mocked(api.get).mockResolvedValue({
			data: {
				data: {
					identities: [
						{
							id: 'email-identity',
							kind: 'email',
							value: 'ada@example.com',
							verified: true,
							primary: false,
							date_created: '2026-01-01T00:00:00.000Z',
						},
					],
				},
			},
		});

		const wrapper = mountIdentities([]);
		await flushPromises();

		expect(wrapper.find('[data-identity="email-identity"]').exists())
			.toBe(true);

		expect(wrapper.find('.remove').exists()).toBe(false);
	});
});

describe('linking a provider', () => {
	test('links each oauth2, openid and saml provider', async () => {
		const wrapper = mountIdentities([
			{ name: 'github', driver: 'oauth2', label: 'GitHub', icon: 'github' },
			{ name: 'keycloak', driver: 'openid' },
			{ name: 'okta', driver: 'saml' },
			{ name: 'ldap', driver: 'ldap' },
		]);

		await flushPromises();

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

	test('shows no link button without a linking provider', async () => {
		const wrapper = mountIdentities([]);
		await flushPromises();

		expect(wrapper.find('.link-provider').exists()).toBe(false);
		expect(wrapper.find('.link-ldap').exists()).toBe(false);
	});

	test('links an LDAP identity through its form (point 17.1 A)', async () => {
		vi.mocked(api.post)
			.mockResolvedValue({ data: { data: { id: 'ldap-identity' } } });

		const wrapper = mountIdentities([{ name: 'ldap', driver: 'ldap' }]);
		await flushPromises();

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

	test('a refused LDAP link shows the api error', async () => {
		const linkError = new Error('Network Error');
		vi.mocked(api.post).mockRejectedValue(linkError);
		const wrapper = mountIdentities([{ name: 'ldap', driver: 'ldap' }]);
		await flushPromises();

		await wrapper.find('.link-ldap button').trigger('click');
		await wrapper.find('.ldap-link').trigger('submit');
		await flushPromises();

		expect(unexpectedError).toHaveBeenCalledWith(linkError);
		expect(wrapper.find('.ldap-link').exists()).toBe(true);
	});
});

describe('verifying an email (ruling 7 A)', () => {
	test('no Verify button on a verified or an SSO identity', async () => {
		const wrapper = mountIdentities([]);
		await flushPromises();

		expect(wrapper.find('.verify').exists()).toBe(false);
	});

	test('a Verify button mails an unverified address', async () => {
		vi.mocked(api.get).mockReset();

		vi.mocked(api.get).mockResolvedValue({
			data: {
				data: {
					identities: [
						{
							id: 'email-identity',
							kind: 'email',
							value: 'ada@example.com',
							verified: false,
							primary: false,
							date_created: '2026-01-01T00:00:00.000Z',
						},
					],
				},
			},
		});

		vi.mocked(api.post).mockResolvedValue({});
		const wrapper = mountIdentities([]);
		await flushPromises();

		await wrapper.find('[data-identity="email-identity"] .verify button')
			.trigger('click');

		await flushPromises();

		expect(api.post).toHaveBeenCalledWith(
			'/users/me/identities/email-identity/verify',
		);

		expect(notify).toHaveBeenCalledWith({
			title: 'A verification mail was sent to ada@example.com',
		});
	});

	test('a refused verification shows the api error', async () => {
		vi.mocked(api.get).mockReset();

		vi.mocked(api.get).mockResolvedValue({
			data: {
				data: {
					identities: [
						{
							id: 'email-identity',
							kind: 'email',
							value: 'ada@example.com',
							verified: false,
							primary: false,
							date_created: '2026-01-01T00:00:00.000Z',
						},
					],
				},
			},
		});

		const verifyError = new Error('Too many requests');
		vi.mocked(api.post).mockRejectedValue(verifyError);
		const wrapper = mountIdentities([]);
		await flushPromises();

		await wrapper.find('[data-identity="email-identity"] .verify button')
			.trigger('click');

		await flushPromises();

		expect(unexpectedError).toHaveBeenCalledWith(verifyError);
		expect(notify).not.toHaveBeenCalled();
	});
});

describe('adding an email (point 25.3 A)', () => {
	test('adds an address to an account holding an email identity', async () => {
		vi.mocked(api.post).mockResolvedValue({ data: { data: { id: 'added' } } });
		const wrapper = mountIdentities([]);
		await flushPromises();

		await wrapper.find('.add-email button').trigger('click');

		await wrapper.find('.added-email input').setValue('ada2@example.com');
		await wrapper.find('.email-add').trigger('submit');
		await flushPromises();

		expect(api.post).toHaveBeenCalledWith('/users/me/identities', {
			kind: 'email',
			value: 'ada2@example.com',
		});

		expect(api.get).toHaveBeenCalledTimes(2);
		expect(wrapper.find('.email-add').exists()).toBe(false);
	});

	test('asks no password from an account that has none (point 14 B)', async () => {
		vi.mocked(api.get).mockReset();

		vi.mocked(api.get).mockResolvedValue({
			data: {
				data: {
					identities: [
						{
							id: 'github-identity',
							kind: 'github',
							value: null,
							provider_email: 'ada@github.example',
							verified: false,
							primary: false,
							date_created: '2026-02-01T00:00:00.000Z',
						},
					],
				},
			},
		});

		vi.mocked(api.post).mockResolvedValue({ data: { data: { id: 'added' } } });
		const wrapper = mountIdentities([]);
		await flushPromises();

		await wrapper.find('.add-email button').trigger('click');
		await wrapper.find('.added-email input').setValue('ada@example.com');
		await wrapper.find('.email-add').trigger('submit');
		await flushPromises();

		expect(api.post).toHaveBeenCalledWith('/users/me/identities', {
			kind: 'email',
			value: 'ada@example.com',
		});

		expect(wrapper.find('.added-password').exists()).toBe(false);
	});

	test('a refused add shows the api error', async () => {
		const addError = new Error('Network Error');
		vi.mocked(api.post).mockRejectedValue(addError);
		const wrapper = mountIdentities([]);
		await flushPromises();

		await wrapper.find('.add-email button').trigger('click');
		await wrapper.find('.email-add').trigger('submit');
		await flushPromises();

		expect(unexpectedError).toHaveBeenCalledWith(addError);
		expect(wrapper.find('.email-add').exists()).toBe(true);
	});
});

describe('setting the primary identity (point 25.3 A)', () => {
	test('flags a non-primary identity primary', async () => {
		vi.mocked(api.patch).mockResolvedValue({});
		const wrapper = mountIdentities([]);
		await flushPromises();

		expect(wrapper.find('[data-identity="email-identity"] .set-primary').exists())
			.toBe(false);

		await wrapper.find('[data-identity="github-identity"] .set-primary button')
			.trigger('click');

		await flushPromises();

		expect(api.patch).toHaveBeenCalledWith(
			'/users/me/identities/github-identity',
			{ primary: true },
		);

		expect(api.get).toHaveBeenCalledTimes(2);
	});

	test('a refused flag shows the api error', async () => {
		const patchError = new Error('Network Error');
		vi.mocked(api.patch).mockRejectedValue(patchError);
		const wrapper = mountIdentities([]);
		await flushPromises();

		await wrapper.find('[data-identity="github-identity"] .set-primary button')
			.trigger('click');

		await flushPromises();

		expect(unexpectedError).toHaveBeenCalledWith(patchError);
	});
});
