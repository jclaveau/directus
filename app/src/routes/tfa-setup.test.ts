import { useAppStore } from '@directus/stores';
import { createTestingPinia } from '@pinia/testing';
import { createHead } from '@unhead/vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createMemoryHistory, createRouter } from 'vue-router';

vi.mock('@/api', () => ({ default: { get: vi.fn(), post: vi.fn() } }));
vi.mock('@/router', () => ({ router: { push: vi.fn() } }));
vi.mock('@/utils/notify', () => ({ notify: vi.fn() }));
vi.mock('@/utils/unexpected-error', () => ({ unexpectedError: vi.fn() }));

import api from '@/api';
import VButton from '@/components/v-button.vue';
import VInput from '@/components/v-input.vue';
import { i18n } from '@/lang';
import { useUserStore } from '@/stores/user';
import { notify } from '@/utils/notify';
import { unexpectedError } from '@/utils/unexpected-error';
import TfaSetupPage from './tfa-setup.vue';

async function mountPage() {
	const testRouter = createRouter({
		history: createMemoryHistory(),
		routes: [
			{ path: '/tfa-setup', component: { template: '<div />' } },
			{ path: '/users/:id', component: { template: '<div />' } },
		],
	});

	await testRouter.push('/tfa-setup');

	const testPinia = createTestingPinia({ createSpy: vi.fn });
	useAppStore(testPinia).authenticated = true;

	const wrapper = mount(TfaSetupPage, {
		global: {
			plugins: [
				i18n,
				testRouter,
				testPinia,
				createHead(),
			],
			components: {
				VButton,
				VInput,
				PublicView: { template: '<div><slot /></div>' },
				VNotice: { template: '<div class="v-notice"><slot /></div>' },
			},
			directives: { focus: {}, tooltip: {} },
			stubs: { VError: true, VIcon: true, VProgressCircular: true },
		},
	});

	await flushPromises();

	return wrapper;
}

beforeEach(() => vi.resetAllMocks());
enableAutoUnmount(afterEach);

test('mails the link of an unverified contact address (329 A)', async () => {
	vi.mocked(api.get).mockResolvedValue({
		data: {
			data: {
				id: 'eve',
				emails: [
					{ id: 'home', address: 'ada@home.test', contact: false },
					{ id: 'work', address: 'ada@work.test', contact: true },
				],
				identities: [{ email: 'home' }],
			},
		},
	});

	const wrapper = await mountPage();

	expect(api.get).toHaveBeenCalledWith('/users/me', {
		params: {
			fields: [
				'id',
				'emails.id',
				'emails.address',
				'emails.contact',
				'identities.email',
			],
		},
	});

	expect(wrapper.get('.v-notice').text()).toContain(
		'Verify your contact address ada@work.test before setting up 2FA.',
	);

	// 333 A: one it can't receive mail at is changed on the account page
	const accountLink = wrapper.get('.account-page a');
	expect(accountLink.attributes('href')).toBe('/users/eve');
	expect(accountLink.text()).toBe('Open your account page');
	expect(useUserStore().hydrate).toHaveBeenCalledTimes(1);

	await wrapper.get('.send-verification button').trigger('click');
	await flushPromises();

	expect(api.post).toHaveBeenCalledWith('/users/me/emails', {
		address: 'ada@work.test',
	});

	expect(notify).toHaveBeenCalledWith({
		title: 'A verification mail was sent to ada@work.test',
	});
});

test('sends an account without address to its page (333 A)', async () => {
	vi.mocked(api.get)
		.mockResolvedValueOnce({
			data: { data: { id: 'eve', emails: [], identities: [{ email: null }] } },
		})
		.mockResolvedValueOnce({
			data: {
				data: {
					id: 'eve',
					emails: [{ id: 'home', address: 'eve@home.test', contact: true }],
					identities: [{ email: null }, { email: 'home' }],
				},
			},
		});

	const wrapper = await mountPage();

	expect(wrapper.get('.v-notice').text()).toContain(
		'Add an email address to your account before setting up 2FA.',
	);

	expect(wrapper.get('.account-page a').attributes('href')).toBe('/users/eve');
	expect(wrapper.find('.send-verification').exists()).toBe(false);
	expect(useUserStore().hydrate).toHaveBeenCalledTimes(1);

	document.dispatchEvent(new Event('visibilitychange'));
	await flushPromises();

	expect(wrapper.find('.v-notice').exists()).toBe(false);
	// The router no longer opens the account page before TFA
	expect(useUserStore().hydrate).toHaveBeenCalledTimes(2);
});

test('shows no notice once the contact address is verified', async () => {
	vi.mocked(api.get).mockResolvedValue({
		data: {
			data: {
				emails: [{ id: 'work', address: 'ada@work.test', contact: true }],
				identities: [{ email: 'work' }],
			},
		},
	});

	const wrapper = await mountPage();

	expect(wrapper.find('.v-notice').exists()).toBe(false);
	expect(wrapper.find('input[type="password"]').exists()).toBe(true);
});

test('drops the notice when the address was verified in another tab', async () => {
	vi.mocked(api.get)
		.mockResolvedValueOnce({
			data: {
				data: {
					emails: [{ id: 'work', address: 'ada@work.test', contact: true }],
					identities: [],
				},
			},
		})
		.mockResolvedValueOnce({
			data: {
				data: {
					emails: [{ id: 'work', address: 'ada@work.test', contact: true }],
					identities: [{ email: 'work' }],
				},
			},
		});

	const wrapper = await mountPage();

	expect(wrapper.find('.v-notice').exists()).toBe(true);

	document.dispatchEvent(new Event('visibilitychange'));
	await flushPromises();

	expect(wrapper.find('.v-notice').exists()).toBe(false);
});

test('shows why the verification mail was not sent', async () => {
	vi.mocked(api.get).mockResolvedValue({
		data: {
			data: {
				emails: [{ id: 'work', address: 'ada@work.test', contact: true }],
				identities: [],
			},
		},
	});

	vi.mocked(api.post).mockRejectedValue(new Error('Too many requests'));

	const wrapper = await mountPage();

	await wrapper.get('.send-verification button').trigger('click');
	await flushPromises();

	expect(unexpectedError).toHaveBeenCalledWith(new Error('Too many requests'));
	expect(notify).not.toHaveBeenCalled();
});
