<script setup lang="ts">
import api, { RequestError } from '@/api';
import { describeApiError, readApiError } from '@/utils/api-error';
import { toAddressProofPage } from '@/utils/address-proof';
import { jwtPayload } from '@/utils/jwt-payload';
import { useHead } from '@unhead/vue';
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';

const props = defineProps<{
	token: string;
}>();

const { t } = useI18n();

const password = ref(null);

const resetting = ref(false);
const error = ref<RequestError | null>(null);
const done = ref(false);

const errorFormatted = computed(() => {
	if (error.value) {
		return describeApiError(error.value);
	}

	return null;
});

// 173.3 A: the account got another login since the mail was sent
const proofPage = computed(() => {
	const proofToken = readApiError(error.value)?.extensions?.proof;

	return proofToken === undefined
		? null
		: toAddressProofPage(proofToken);
});

const signInLink = computed(() => `/login`);

const email = computed(() => jwtPayload(props.token).email);

// 327 B: in the token of a verified address only
const otherLogins = computed<{ provider?: string; address?: string }[]>(() => {
	return jwtPayload(props.token).otherLogins ?? [];
});

async function onSubmit() {
	resetting.value = true;
	error.value = null;

	try {
		await api.post(`/auth/password/reset`, {
			password: password.value,
			token: props.token,
		});

		done.value = true;
	} catch (err: any) {
		error.value = err;
	} finally {
		resetting.value = false;
	}
}

useHead({
	title: t('reset_password'),
});
</script>

<template>
	<form @submit.prevent="onSubmit">
		<v-input :model-value="email" disabled />
		<template v-if="otherLogins.length > 0">
			<v-notice type="warning">{{ t('reset_other_logins_warning') }}</v-notice>
			<ul class="other-logins">
				<li
					v-for="({ provider, address }, loginIndex) in otherLogins"
					:key="loginIndex"
				>
					{{ [provider, address].filter(Boolean).join(': ') }}
				</li>
			</ul>
		</template>
		<v-input
			v-model="password"
			:placeholder="t('password')"
			autofocus
			autocomplete="username"
			type="password"
			:disabled="done"
		/>
		<v-notice v-if="done" type="success">{{ t('password_reset_successful') }}</v-notice>
		<v-notice v-if="error" type="danger">
			{{ errorFormatted }}
		</v-notice>
		<v-button v-if="proofPage" class="open-proof" large :to="proofPage">
			{{ t('continue_label') }}
		</v-button>
		<v-button v-else-if="!done" type="submit" :loading="resetting" large>
			{{ t('reset') }}
		</v-button>
		<v-button v-else large :to="signInLink">{{ t('sign_in') }}</v-button>
	</form>
</template>

<style lang="scss" scoped>
.v-input,
.v-notice,
.other-logins {
	margin-block-end: 20px;
}
</style>
