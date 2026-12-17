<script setup lang="ts">
import { getVueComponentName } from '@/utils/get-vue-component-name';
import { kebabCase } from 'lodash';
import { computed, onErrorCaptured, ref, watch } from 'vue';

interface Props {
	/** Unique name to identify component wrapped by this error boundary */
	name?: string;
	/** Stops propagating the error to the parent */
	stopPropagation?: boolean;
	/** Renders the slot again once this value changes after an error */
	resetOn?: unknown;
}

const props = withDefaults(defineProps<Props>(), {
	name: undefined,
	stopPropagation: true,
	resetOn: undefined,
});

const error = ref<Error | null>(null);

const hasError = computed(() => !!error.value);

// Read only while an error shows, so a healthy slot never walks `resetOn`.
watch(
	() => {
		if (!hasError.value) {
			return undefined;
		}

		return props.resetOn;
	},
	(resetValue, previousResetValue) => {
		if (resetValue === undefined || previousResetValue === undefined) {
			return;
		}

		error.value = null;
	},
	{ deep: true },
);

onErrorCaptured((err, vm, info) => {
	error.value = err;
	const source = props.name ? kebabCase(props.name) : getVueComponentName(vm);
	// eslint-disable-next-line no-console
	console.warn(`[${source}-error] ${info}`);
	// eslint-disable-next-line no-console
	console.warn(err);
	if (props.stopPropagation) return false;

	return;
});
</script>

<template>
	<template v-if="hasError">
		<template v-if="$slots.fallback">
			<slot name="fallback" v-bind="{ error }" />
		</template>
	</template>
	<slot v-else></slot>
</template>
