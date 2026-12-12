<script setup lang="ts">
import api, { RequestError } from '@/api';
import { login } from '@/auth';
import { translateAPIError } from '@/lang';
import { describeApiError, readApiError } from '@/utils/api-error';
import { toPendingPage } from '@/utils/pending-address';
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRouter } from 'vue-router';

const props = defineProps<{
	provider: string;
	label: string;
}>();

const { t } = useI18n();
const router = useRouter();
const registering = ref(false);
const identifier = ref<string | null>(null);
const password = ref<string | null>(null);
const error = ref<RequestError | string | null>(null);

const errorFormatted = computed(() => {
	return typeof error.value === 'string'
		? translateAPIError(error.value)
		: describeApiError(error.value);
});

// Point 25.3 B: the bind registers the account, a login then opens its session
async function onSubmit() {
	if (identifier.value === null || password.value === null) {
		error.value = 'INVALID_CREDENTIALS';
		return;
	}

	const credentials = {
		identifier: identifier.value,
		password: password.value,
	};

	registering.value = true;

	try {
		await api.post(`/users/register/${props.provider}`, credentials);
		await login({ provider: props.provider, credentials });
		router.push('/content');
	}
	catch (err: any) {
		const pendingToken = readApiError(err)?.extensions?.pending;

		if (pendingToken !== undefined) {
			router.push(toPendingPage(pendingToken));
			return;
		}

		error.value = err;
	}
	finally {
		registering.value = false;
	}
}
</script>

<template>
	<form class="register-ldap-form" @submit.prevent="onSubmit">
		<v-divider />
		<p class="type-label">{{ t('register_with', { provider: label }) }}</p>
		<v-input
			v-model="identifier"
			class="ldap-identifier"
			autocomplete="username"
			:placeholder="t('identifier')"
		/>
		<v-input
			v-model="password"
			class="ldap-password"
			type="password"
			autocomplete="new-password"
			:placeholder="t('password')"
		/>
		<v-notice v-if="error" type="warning">
			{{ errorFormatted }}
		</v-notice>
		<v-button class="register-ldap" type="submit" :loading="registering" large>
			<v-text-overflow :text="t('register')" />
		</v-button>
	</form>
</template>

<style lang="scss" scoped>
.v-divider,
.type-label,
.v-input,
.v-notice {
	margin-block-end: 20px;
}

.register-ldap {
	max-inline-size: 50%;
}
</style>
