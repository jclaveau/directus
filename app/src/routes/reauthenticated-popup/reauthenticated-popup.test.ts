import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, expect, test, vi } from 'vitest';
import { createMemoryHistory, createRouter } from 'vue-router';
import ReauthenticatedPopup from './reauthenticated-popup.vue';

afterEach(() => {
	vi.restoreAllMocks();
});

test.each([
	['/reauthenticated', { refusalCode: null }],
	[
		'/reauthenticated?reason=INVALID_CREDENTIALS',
		{ refusalCode: 'INVALID_CREDENTIALS' },
	],
])('the popup of %s tells the Studio and closes (188 A)', async (
	pagePath,
	toldResult,
) => {
	const testRouter = createRouter({
		history: createMemoryHistory(),
		routes: [{ path: '/reauthenticated', component: ReauthenticatedPopup }],
	});

	await testRouter.push(pagePath);

	const closedWindow = vi.spyOn(window, 'close').mockReturnValue(undefined);
	const studioChannel = new BroadcastChannel('directus-reauthentication');
	const toldMessages: unknown[] = [];
	studioChannel.onmessage = (event) => toldMessages.push(event.data);

	mount(ReauthenticatedPopup, { global: { plugins: [testRouter] } });
	await flushPromises();

	await vi.waitFor(() => expect(toldMessages).toStrictEqual([toldResult]));
	expect(closedWindow).toHaveBeenCalledOnce();
	studioChannel.close();
});
