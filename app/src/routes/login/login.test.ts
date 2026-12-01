import type { GlobalMountOptions } from '@/__utils__/types';
import vIcon from '@/components/v-icon/v-icon.vue';
import vImage from '@/components/v-image.vue';
import vSelect from '@/components/v-select/v-select.vue';
import MarkdownDirective from '@/directives/markdown';
import { useServerStore } from '@/stores/server';
import publicView from '@/views/public/public-view.vue';
import { useAppStore } from '@directus/stores';
import { createTestingPinia } from '@pinia/testing';
import { mount } from '@vue/test-utils';
import { setActivePinia } from 'pinia';
import { beforeEach, expect, test, vi } from 'vitest';
import { createI18n } from 'vue-i18n';
import { createHead } from '@unhead/vue';
import ContinueAs from './components/continue-as.vue';
import LdapForm from './components/login-form/ldap-form.vue';
import LoginForm from './components/login-form/login-form.vue';
import SsoLinks from './components/sso-links.vue';
import LoginComponent from './login.vue';

const i18n = createI18n({ legacy: false });

const global: GlobalMountOptions = {
	components: { publicView, vSelect, vIcon, vImage },
	directives: { md: MarkdownDirective },
	stubs: { routerLink: true, publicView: false },
	plugins: [i18n, createHead()],
};

// silences locale message not found warnings
vi.spyOn(i18n.global, 't').mockImplementation((key: any) => key);

beforeEach(() => {
	setActivePinia(
		createTestingPinia({
			createSpy: vi.fn,
			stubActions: false,
			initialState: {
				serverStore: {
					info: {
						project: {
							project_name: null,
							project_descriptor: null,
							project_logo: null,
							project_color: '#6644FF', // ensure Color() usage in public-view doesn't cause error
							default_language: null,
							public_foreground: null,
							public_background: null,
							public_note: null,
							custom_css: null,
						},
					},
				},
			},
		}),
	);
});

test('show continue-as when authenticated', () => {
	const appStore = useAppStore();
	appStore.authenticated = true;

	const wrapper = mount(LoginComponent, { global, shallow: true });

	expect(wrapper.findComponent(ContinueAs).exists()).toBe(true);
	expect(wrapper.findComponent(LdapForm).exists()).toBe(false);
	expect(wrapper.findComponent(LoginForm).exists()).toBe(false);
	expect(wrapper.findComponent(SsoLinks).exists()).toBe(false);
});

test('show login form and sso links when unauthenticated', () => {
	const appStore = useAppStore();
	appStore.authenticated = false;

	const serverStore = useServerStore();
	serverStore.auth.providers = [{ protocol: 'password', name: 'email' }];

	const wrapper = mount(LoginComponent, { global, shallow: true });

	expect(wrapper.findComponent(ContinueAs).exists()).toBe(false);
	expect(wrapper.findComponent(LdapForm).exists()).toBe(false);
	expect(wrapper.findComponent(LoginForm).exists()).toBe(true);
	expect(wrapper.findComponent(SsoLinks).exists()).toBe(true);
});

test('show login form when unauthenticated and protocol is password', () => {
	const appStore = useAppStore();
	appStore.authenticated = false;

	const serverStore = useServerStore();
	serverStore.auth.providers = [{ protocol: 'password', name: 'passwordProvider' }];

	const wrapper = mount(LoginComponent, { global, shallow: true });

	expect(wrapper.findComponent(ContinueAs).exists()).toBe(false);
	expect(wrapper.findComponent(LdapForm).exists()).toBe(false);
	expect(wrapper.findComponent(LoginForm).exists()).toBe(true);
	expect(wrapper.findComponent(SsoLinks).exists()).toBe(true);
});

test('show ldap form when unauthenticated and protocol is ldap', () => {
	const appStore = useAppStore();
	appStore.authenticated = false;

	const serverStore = useServerStore();
	serverStore.auth.providers = [{ protocol: 'ldap', name: 'ldapProvider' }];

	const wrapper = mount(LoginComponent, { global, shallow: true });

	expect(wrapper.findComponent(ContinueAs).exists()).toBe(false);
	expect(wrapper.findComponent(LdapForm).exists()).toBe(true);
	expect(wrapper.findComponent(LoginForm).exists()).toBe(false);
	expect(wrapper.findComponent(SsoLinks).exists()).toBe(true);
});

test('show no login form when the email provider is not listed', () => {
	const appStore = useAppStore();
	appStore.authenticated = false;

	const serverStore = useServerStore();
	serverStore.auth.providers = [{ protocol: 'oauth2', name: 'github' }];

	const wrapper = mount(LoginComponent, { global, shallow: true });

	expect(wrapper.findComponent(ContinueAs).exists()).toBe(false);
	expect(wrapper.findComponent(LdapForm).exists()).toBe(false);
	expect(wrapper.findComponent(LoginForm).exists()).toBe(false);
	expect(wrapper.findComponent(SsoLinks).exists()).toBe(true);
});

test('show the email login form first when listed after ldap', () => {
	const appStore = useAppStore();
	appStore.authenticated = false;

	const serverStore = useServerStore();

	serverStore.auth.providers = [
		{ protocol: 'ldap', name: 'ldapProvider' },
		{ protocol: 'password', name: 'email' },
	];

	const wrapper = mount(LoginComponent, { global, shallow: true });

	expect(wrapper.findComponent(LdapForm).exists()).toBe(false);
	expect(wrapper.findComponent(LoginForm).props('provider')).toBe('email');
});

test.each([
	{ protocol: 'password', name: 'email' },
	{ protocol: 'ldap', name: 'ldapProvider' },
])('link /register when the $name provider registers', (authProvider) => {
	useAppStore().authenticated = false;

	useServerStore().auth.providers = [
		{ protocol: 'oauth2', name: 'github', allowPublicRegistration: true },
		{ ...authProvider, allowPublicRegistration: true },
	];

	const wrapper = mount(LoginComponent, { global, shallow: true });

	expect(wrapper.find('.registration-wrapper').exists()).toBe(true);
});

test('link no /register when only an SSO provider registers', () => {
	useAppStore().authenticated = false;

	useServerStore().auth.providers = [
		{ protocol: 'password', name: 'email', allowPublicRegistration: false },
		{ protocol: 'oauth2', name: 'github', allowPublicRegistration: true },
		{ protocol: 'openid', name: 'google', allowPublicRegistration: true },
	];

	const wrapper = mount(LoginComponent, { global, shallow: true });

	expect(wrapper.find('.registration-wrapper').exists()).toBe(false);
});
