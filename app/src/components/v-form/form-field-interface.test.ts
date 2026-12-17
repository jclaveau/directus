import { i18n } from '@/lang';
import { parseFilter } from '@/utils/parse-filter';
import { createTestingPinia } from '@pinia/testing';
import { flushPromises, mount } from '@vue/test-utils';
import { setActivePinia } from 'pinia';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { render } from 'micromustache';
import { computed, defineComponent, h, inject, ref } from 'vue';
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
			components: {
				VErrorBoundary,
				VNotice,
				InterfaceBroken: defineComponent({
					setup() {
						throw new Error('interface broken');
					},
				}),
			},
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
				// Parses its `filter` option the way file, files, list-m2m and the
				// other relational interfaces do: in a computed their template reads.
				InterfaceFilteredSelect: defineComponent({
					props: { filter: { type: Object, default: null } },
					setup(props) {
						const customFilter = computed(() => parseFilter(props.filter));

						return () => h('div', JSON.stringify(customFilter.value));
					},
				}),
			},
		},
	});

	await flushPromises();

	expect(wrapper.find('.v-notice').text()).toBe(
		'"$NOW(-1 dya)" holds no date adjustment',
	);
});

test('an interface refusal clears once the values make it readable', async () => {
	const itemValues = ref<Record<string, unknown>>({ days: '' });

	const wrapper = mount(FormFieldInterface, {
		props: {
			field: {
				field: 'owner',
				name: 'Owner',
				collection: 'articles',
				type: 'integer',
				meta: { interface: 'filtered-select' },
			},
		},
		global: {
			plugins: [i18n],
			provide: { values: itemValues },
			stubs: ['v-icon', 'v-skeleton-loader'],
			components: {
				VErrorBoundary,
				VNotice,
				// Renders its filter from the item's values, as select-dropdown-m2o
				// and the other relational interfaces do.
				InterfaceFilteredSelect: defineComponent({
					setup() {
						const values = inject('values', ref({}));

						const customFilter = computed(() => {
							return parseFilter({
								due_on: {
									_gte: render('$NOW(-{{days}} days)', values.value),
								},
							});
						});

						return () => {
							return h(
								'div',
								{ class: 'filtered-select' },
								JSON.stringify(customFilter.value),
							);
						};
					},
				}),
			},
		},
	});

	await flushPromises();

	expect(wrapper.find('.v-notice').text()).toBe(
		'"$NOW(- days)" holds no date adjustment',
	);

	itemValues.value = { days: 3 };
	await flushPromises();

	expect(wrapper.find('.v-notice').exists()).toBe(false);
	expect(wrapper.find('.filtered-select').exists()).toBe(true);
});
