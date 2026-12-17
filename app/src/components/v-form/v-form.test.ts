import { i18n } from '@/lang';
import { createTestingPinia } from '@pinia/testing';
import { mount } from '@vue/test-utils';
import { setActivePinia } from 'pinia';
import { beforeEach, expect, test, vi } from 'vitest';
import { ref } from 'vue';
import VNotice from '../v-notice.vue';
import VForm from './v-form.vue';

vi.mock('@/composables/use-extension', () => {
	return {
		useExtension: () => ref({ id: 'input' }),
	};
});

beforeEach(() => {
	setActivePinia(
		createTestingPinia({
			createSpy: vi.fn,
			initialState: {
				userStore: {
					currentUser: {
						id: '1',
						role: { id: '1' },
						roles: [{ id: '1' }],
					},
				},
			},
		}),
	);
});

test('a hidden field a refused condition shows names the refusal instead', () => {
	const wrapper = mount(VForm, {
		props: {
			fields: [
				{
					collection: 'articles',
					field: 'reason',
					name: 'Reason',
					type: 'string',
					schema: null,
					meta: {
						interface: 'input',
						hidden: true,
						conditions: [
							{
								name: 'overdue',
								rule: { due_on: { _lt: '$NOW(-1 dya)' } },
								hidden: false,
							},
						],
					},
				},
			] as any,
		},
		global: {
			plugins: [i18n],
			stubs: ['form-field', 'v-divider', 'v-info'],
			components: { VNotice },
		},
	});

	expect(wrapper.find('.v-notice').text()).toBe(
		'"$NOW(-1 dya)" holds no date adjustment',
	);

	expect(wrapper.find('form-field-stub').exists()).toBe(false);
});
