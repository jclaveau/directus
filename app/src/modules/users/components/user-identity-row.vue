<script setup lang="ts">
import formatTitle from '@directus/format-title';
import type { UserIdentity } from '@directus/types';
import { useI18n } from 'vue-i18n';

defineProps<{
	identity: Pick<UserIdentity, 'id' | 'kind' | 'value'>;
	removable: boolean;
}>();

defineEmits<{
	remove: [];
}>();

const { t } = useI18n();
</script>

<template>
	<div class="identity" :data-identity="identity.id">
		<v-icon name="account_circle" small />
		<span class="kind">{{ formatTitle(identity.kind) }}</span>
		<span v-if="identity.value" class="value">{{ identity.value }}</span>
		<span v-else class="value hidden">{{ t('hidden') }}</span>
		<v-button
			v-if="removable"
			v-tooltip="t('remove')"
			class="remove"
			icon
			x-small
			secondary
			@click="$emit('remove')"
		>
			<v-icon name="close" small />
		</v-button>
	</div>
</template>

<style lang="scss" scoped>
.identity {
	display: flex;
	gap: 8px;
	align-items: center;
	padding-block: 4px;
	padding-inline-start: 26px;

	.hidden {
		color: var(--theme--foreground-subdued);
		font-style: italic;
	}

	.remove {
		margin-inline-start: auto;
	}
}
</style>
