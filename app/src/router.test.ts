import { useAppStore } from '@directus/stores';
import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { defineComponent, h } from 'vue';
import { Router, createMemoryHistory, createRouter } from 'vue-router';

const testComponent = defineComponent({
	render: () => h('div'),
});

const nonPublicRoutes = ['first', 'second', 'third'].map((route) => ({
	name: route,
	path: `/${route}`,
	component: testComponent,
	meta: {}, // make sure 'meta.public' is not set so that they are tracked
}));

let router: Router;
const authRefresh = vi.fn();
const userStoreTrackPage = vi.fn();
let currentUser: Record<string, unknown> | null = null;

vi.mock('@/auth', () => ({
	refresh: authRefresh,
}));

vi.mock('@/hydrate', () => ({
	hydrate: vi.fn(),
}));

vi.mock('@/stores/server', () => ({
	useServerStore: vi.fn().mockReturnValue({
		info: {
			project: null,
		},
		hydrate: vi.fn(),
	}),
}));

vi.mock('@/stores/user', () => ({
	useUserStore: vi.fn().mockImplementation(() => {
		return {
			trackPage: userStoreTrackPage,
			currentUser,
		};
	}),
}));

beforeEach(async () => {
	setActivePinia(
		createTestingPinia({
			createSpy: vi.fn,
		}),
	);

	const importedRouter = await import('./router');

	router = createRouter({
		history: createMemoryHistory(), // intentionally use memory for tests
		routes: [...importedRouter.defaultRoutes, ...nonPublicRoutes],
	});

	router.beforeEach(importedRouter.onBeforeEach);
	router.afterEach(importedRouter.onAfterEach);
});

afterEach(() => {
	// Ensure the internal firstLoad variable in the imported router
	// is reset before every test
	vi.resetModules();

	vi.clearAllMocks();
	currentUser = null;
});

describe('onBeforeEach', () => {
	test('should try retrieving a fresh access token on first load', async () => {
		router.push('/');
		await router.isReady();

		expect(authRefresh).toHaveBeenCalledOnce();
	});

	test('should not try retrieving a fresh access token after the first load', async () => {
		router.push('/');
		await router.isReady();

		// clear calls since there was an initial auth refresh
		authRefresh.mockClear();

		await router.push('/login');

		expect(authRefresh).not.toHaveBeenCalled();
	});

	test('should not try retrieving a fresh access token after the first load', async () => {
		router.push('/');
		await router.isReady();

		// clear calls since there was an initial auth refresh
		authRefresh.mockClear();

		await router.push('/login');

		expect(authRefresh).not.toHaveBeenCalled();
	});

	test('opens the page of an address another account holds', async () => {
		await router.push('/login?continue=#proof=a.b.c');

		expect(router.currentRoute.value.path).toBe('/address-proof');
		expect(router.currentRoute.value.hash).toBe('#proof=a.b.c');
	});

	test('keeps an account without an address on its page (175 A)', async () => {
		router.push('/');
		await router.isReady();

		const appStore = useAppStore();
		appStore.hydrated = true;
		appStore.authenticated = true;
		currentUser = { id: 'eve', emails: [], identities: [] };

		await router.push('/first');
		expect(router.currentRoute.value.path).toBe('/users/eve');

		await router.push('/logout');
		expect(router.currentRoute.value.path).toBe('/users/eve');

		await router.push('/verify-email?token=a.b.c');
		expect(router.currentRoute.value.path).toBe('/verify-email');
	});

	describe('an enforced TFA not set up yet (333 A)', () => {
		beforeEach(async () => {
			router.push('/');
			await router.isReady();

			const appStore = useAppStore();
			appStore.hydrated = true;
			appStore.authenticated = true;
		});

		test('leaves its account page to an unverified contact', async () => {
			currentUser = {
				id: 'eve',
				enforce_tfa: true,
				tfa_secret: null,
				emails: [
					{ id: 'home', contact: false },
					{ id: 'lost', contact: true },
				],
				identities: [{ id: 'home-link', email: 'home' }],
			};

			await router.push('/users/eve?reason=INVALID_CREDENTIALS');

			expect(router.currentRoute.value.fullPath)
				.toBe('/users/eve?reason=INVALID_CREDENTIALS');

			await router.push('/users/ada');

			expect(router.currentRoute.value.fullPath)
				.toBe('/tfa-setup?redirect=/users/ada');

			await router.push('/content');

			expect(router.currentRoute.value.fullPath)
				.toBe('/tfa-setup?redirect=/content');
		});

		test('asks TFA there once a verified address is contact', async () => {
			currentUser = {
				id: 'eve',
				enforce_tfa: true,
				tfa_secret: null,
				emails: [
					{ id: 'home', contact: true },
					{ id: 'lost', contact: false },
				],
				identities: [{ id: 'home-link', email: 'home' }],
			};

			await router.push('/users/eve');

			expect(router.currentRoute.value.fullPath)
				.toBe('/tfa-setup?redirect=/users/eve');
		});

		test('leaves it to an account without address', async () => {
			currentUser = {
				id: 'eve',
				enforce_tfa: true,
				tfa_secret: null,
				emails: [],
				identities: [],
			};

			await router.push('/content');

			expect(router.currentRoute.value.fullPath)
				.toBe('/tfa-setup?redirect=/content');

			await router.push('/users/eve');
			expect(router.currentRoute.value.fullPath).toBe('/users/eve');

			await router.push('/logout');
			expect(router.currentRoute.value.fullPath).toBe('/users/eve');
		});

		test('leaves it to a login whose provider sent no address', async () => {
			currentUser = {
				id: 'eve',
				enforce_tfa: true,
				tfa_secret: null,
				emails: [],
				identities: [{ id: 'discord-identity', email: null }],
			};

			await router.push('/users/eve');
			expect(router.currentRoute.value.fullPath).toBe('/users/eve');
		});
	});
});

describe('onAfterEach', () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	test('should not trackPage for public routes', async () => {
		router.push('/');
		await router.isReady();

		expect(userStoreTrackPage).not.toHaveBeenCalled();
	});

	test('should only trackPage once when routing multiple times before the setTimeout duration ends', async () => {
		router.push('/');
		await router.isReady();

		// mock authenticated to prevent redirection back to login page
		const appStore = useAppStore();
		appStore.hydrated = true;
		appStore.authenticated = true;

		for (const route of nonPublicRoutes.map((route) => route.path)) {
			await router.push(route);
		}

		// advance past the trackTimeout duration
		vi.advanceTimersByTime(1000);
		expect(userStoreTrackPage).toHaveBeenCalledOnce();
	});
});
