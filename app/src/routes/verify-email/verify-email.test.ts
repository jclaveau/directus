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
import { useUserStore } from '@/stores/user';
import VerifyEmailPage from './verify-email.vue';

async function mountPage(pagePath: string, sessionOpen: boolean) {
	const testRouter = createRouter({
		history: createMemoryHistory(),
		routes: ['/login', '/content', '/verify-email'].map((routePath) => {
			return { path: routePath, component: { template: '<div />' } };
		}),
	});

	await testRouter.push(pagePath);

	const testPinia = createTestingPinia({
		createSpy: vi.fn,
		initialState: { serverStore: { auth: { providers: [] } } },
	});

	const appStore = useAppStore(testPinia);
	appStore.authenticated = sessionOpen;
	appStore.hydrated = sessionOpen;

	const wrapper = mount(VerifyEmailPage, {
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

test('a verified address lets its account in again (175 A)', async () => {
	vi.mocked(api.post).mockResolvedValue({});
	const wrapper = await mountPage('/verify-email?token=a.b.c', true);

	expect(wrapper.find('.email-verified').text())
		.toBe('Your email address is verified.');

	expect(wrapper.find('.v-button a').attributes('href')).toBe('/content');
	expect(useUserStore().hydrate).toHaveBeenCalledTimes(1);
});

test('a visitor without a session is sent to the login after it', async () => {
	vi.mocked(api.post).mockResolvedValue({});
	const wrapper = await mountPage('/verify-email?token=a.b.c', false);

	expect(wrapper.find('.v-button a').attributes('href')).toBe('/login');
	expect(useUserStore().hydrate).not.toHaveBeenCalled();
});

test('a url without its token sends nothing', async () => {
	const wrapper = await mountPage('/verify-email', false);

	expect(wrapper.find('.no-token').exists()).toBe(true);
	expect(api.post).not.toHaveBeenCalled();
});
