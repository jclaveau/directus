<script setup lang="ts">
import { useUserStore } from '@/stores/user';
import { useAppStore } from '@directus/stores';
import { useHead } from '@unhead/vue';
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute } from 'vue-router';
import VerifyAddress from './verify-address.vue';

const { t } = useI18n();

const route = useRoute();
const appStore = useAppStore();
const userStore = useUserStore();

const addressVerified = ref(false);

const verifyToken = computed(() => {
	return Array.isArray(route.query.token)
		? route.query.token[0]
		: route.query.token;
});

async function showVerified() {
	addressVerified.value = true;

	// 175 A: an account waiting for an address is let in again
	if (appStore.hydrated) {
		await userStore.hydrate();
	}
}

useHead({
	title: t('address_verify'),
});
</script>

<template>
	<public-view>
		<h1 class="type-title">{{ t('address_verify') }}</h1>

		<v-notice v-if="!verifyToken" class="no-token" type="danger">
			{{ t('errors.INVALID_TOKEN') }}
		</v-notice>
		<verify-address
			v-else-if="!addressVerified"
			:token="verifyToken"
			@verified="showVerified"
		/>
		<template v-else>
			<v-notice class="email-verified" type="success">
				{{ t('address_verified') }}
			</v-notice>
			<v-button large :to="appStore.authenticated ? '/content' : '/login'">
				{{ appStore.authenticated ? t('continue_label') : t('sign_in') }}
			</v-button>
		</template>
	</public-view>
</template>

<style lang="scss" scoped>
h1,
.v-notice {
	margin-block-end: 20px;
}
</style>
