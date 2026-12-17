import { i18n } from '@/lang';
import { parseFilter } from '@/utils/parse-filter';
import { createTestingPinia } from '@pinia/testing';
import { flushPromises, mount } from '@vue/test-utils';
import { setActivePinia } from 'pinia';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { computed, defineComponent, h, ref } from 'vue';
import VErrorBoundary from '../v-error-boundary.vue';
import VNotice from '../v-notice.vue';
import FormFieldInterface from './form-field-interface.vue';

vi.mock('@/composables/use-extension', () => {
	return {
		useExtension: () => ref({ id: 'filtered-select' }),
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

	vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
	vi.restoreAllMocks();
});

// Parses its `filter` option the way file, files, list-m2m and the other
// relational interfaces parse theirs: in a computed their template reads.
const InterfaceFilteredSelect = defineComponent({
	props: { filter: { type: Object, default: null } },
	setup(props) {
		const customFilter = computed(() => parseFilter(props.filter));

		return () => h('div', JSON.stringify(customFilter.value));
	},
});

const InterfaceBroken = defineComponent({
	setup() {
		throw new Error('interface broken');
	},
});

test('an interface failing otherwise shows the unexpected error', async () => {
	const wrapper = mount(FormFieldInterface, {
		props: {
			field: {
				field: 'owner',
				name: 'Owner',
				collection: 'articles',
				type: 'integer',
				meta: { interface: 'broken' },
			},
		},
		global: {
			plugins: [i18n],
			stubs: ['v-icon', 'v-skeleton-loader'],
			components: { VErrorBoundary, VNotice, InterfaceBroken },
		},
	});

	await flushPromises();

	expect(wrapper.find('.v-notice').text()).toBe('Unexpected Error');
});

test('an interface filter holding an unreadable $NOW names it', async () => {
	const wrapper = mount(FormFieldInterface, {
		props: {
			field: {
				field: 'owner',
				name: 'Owner',
				collection: 'articles',
				type: 'integer',
				meta: {
					interface: 'filtered-select',
					options: { filter: { due_on: { _gte: '$NOW(-1 dya)' } } },
				},
			},
		},
		global: {
			plugins: [i18n],
			stubs: ['v-icon', 'v-skeleton-loader'],
			components: {
				VErrorBoundary,
				VNotice,
				InterfaceFilteredSelect,
			},
		},
	});

	await flushPromises();

	expect(wrapper.find('.v-notice').text()).toBe(
		'"$NOW(-1 dya)" holds no date adjustment',
	);
});
