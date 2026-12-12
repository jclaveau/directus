import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, expect, test, vi } from 'vitest';
import { createI18n } from 'vue-i18n';

const routerPush = vi.fn();

vi.mock('vue-router', () => ({ useRouter: () => ({ push: routerPush }) }));
vi.mock('@/api', () => ({ default: { post: vi.fn() } }));
vi.mock('@/auth', () => ({ login: vi.fn() }));
vi.mock('@/lang', () => ({ translateAPIError: (code: string) => code }));

import api from '@/api';
import { login } from '@/auth';
import VInput from '@/components/v-input.vue';
import RegisterLdapForm from './register-ldap-form.vue';

const i18n = createI18n({ legacy: false });

vi.spyOn(i18n.global, 't').mockImplementation((key: any) => key);

beforeEach(() => {
	vi.mocked(api.post).mockReset();
	vi.mocked(login).mockReset();
	routerPush.mockReset();
});

test('registers the bound account, then logs it in (point 25.3 A)', async () => {
	vi.mocked(api.post).mockResolvedValue({});

	const wrapper = mount(RegisterLdapForm, {
		props: { provider: 'corp', label: 'Corp' },
		global: { plugins: [i18n], components: { VInput } },
	});

	await wrapper.find('.ldap-identifier input').setValue('ada');
	await wrapper.find('.ldap-password input').setValue('p4ss');
	await wrapper.find('form').trigger('submit');
	await flushPromises();

	expect(api.post).toHaveBeenCalledWith('/users/register/corp', {
		identifier: 'ada',
		password: 'p4ss',
	});

	expect(login).toHaveBeenCalledWith({
		provider: 'corp',
		credentials: { identifier: 'ada', password: 'p4ss' },
	});

	expect(routerPush).toHaveBeenCalledWith('/content');
});

test('a refused register shows its error code and logs nothing in', async () => {
	vi.mocked(api.post).mockRejectedValue({
		errors: [{ extensions: { code: 'FORBIDDEN' } }],
	});

	const wrapper = mount(RegisterLdapForm, {
		props: { provider: 'corp', label: 'Corp' },
		global: { plugins: [i18n], components: { VInput } },
	});

	await wrapper.find('.ldap-identifier input').setValue('ada');
	await wrapper.find('.ldap-password input').setValue('p4ss');
	await wrapper.find('form').trigger('submit');
	await flushPromises();

	expect(login).not.toHaveBeenCalled();
	expect(wrapper.find('v-notice').text()).toBe('FORBIDDEN');
});

test('an empty form sends nothing', async () => {
	const wrapper = mount(RegisterLdapForm, {
		props: { provider: 'corp', label: 'Corp' },
		global: { plugins: [i18n], components: { VInput } },
	});

	await wrapper.find('form').trigger('submit');
	await flushPromises();

	expect(api.post).not.toHaveBeenCalled();
	expect(wrapper.find('v-notice').text()).toBe('INVALID_CREDENTIALS');
});

test('an address held by another account opens its page (173.1 A)', async () => {
	vi.mocked(api.post).mockRejectedValue({
		response: {
			data: {
				errors: [{
					message: 'ada@proton.me is on another account.',
					extensions: {
						code: 'ADDRESS_ON_OTHER_ACCOUNT',
						pending: 'a.b.c',
					},
				}],
			},
		},
	});

	const wrapper = mount(RegisterLdapForm, {
		props: { provider: 'corp', label: 'Corp' },
		global: { plugins: [i18n], components: { VInput } },
	});

	await wrapper.find('.ldap-identifier input').setValue('ada');
	await wrapper.find('.ldap-password input').setValue('p4ss');
	await wrapper.find('form').trigger('submit');
	await flushPromises();

	expect(login).not.toHaveBeenCalled();

	expect(routerPush).toHaveBeenCalledWith({
		path: '/pending-address',
		hash: '#pending=a.b.c',
	});
});
