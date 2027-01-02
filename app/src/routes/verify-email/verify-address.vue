<script setup lang="ts">
import api from '@/api';
import AccountLogin from '@/routes/address-proof/components/account-login.vue';
import { describeApiError, readApiError } from '@/utils/api-error';
import { readAddressProofPage } from '@/utils/address-proof';
import { useAppStore } from '@directus/stores';
import { onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute, useRouter } from 'vue-router';

const props = defineProps<{
	token: string;
}>();

const emit = defineEmits<{
	verified: [];
}>();

const { t } = useI18n();

const route = useRoute();
const router = useRouter();
const appStore = useAppStore();

const isVerifying = ref(true);
const errorText = ref<string | null>(null);

/** The account's providers once its login is asked (185 A) */
const loginProviders = ref<string[] | null>(null);
// 462 A: asked once the password alone was refused for it
const otpAsked = ref(false);

// A session cookie is withheld from a click in a mail, not from this request
onMounted(() => verifyAddress());

async function verifyAddress(
	accountPassword: string | null = null,
	accountOtp: string | null = null,
) {
	isVerifying.value = true;
	errorText.value = null;

	try {
		await api.post('/users/emails/verify', {
			token: props.token,
			...accountPassword !== null && { password: accountPassword },
			...accountOtp !== null && { otp: accountOtp },
		});

		emit('verified');
	}
	catch (error) {
		const proofPage = readAddressProofPage(error);

		if (proofPage) {
			await router.replace(proofPage);
			return;
		}

		const errorExtensions = readApiError(error)?.extensions;
		const asksLogin = errorExtensions?.code === 'ACCOUNT_LOGIN_REQUIRED';

		if (!otpAsked.value && errorExtensions?.code === 'INVALID_OTP') {
			otpAsked.value = true;
			return;
		}

		if (asksLogin) {
			loginProviders.value = errorExtensions.providers ?? [];
		}

		// Nobody is logged in yet: asking for it is no refusal
		if (!asksLogin || appStore.authenticated) {
			errorText.value = describeApiError(error);
		}
	}
	finally {
		isVerifying.value = false;
	}
}
</script>

<template>
	<div class="verify-address">
		<v-progress-circular v-if="isVerifying && !loginProviders" indeterminate />

		<v-notice v-if="errorText" class="refusal" type="warning">
			{{ errorText }}
		</v-notice>

		<template v-if="loginProviders">
			<p class="intro">{{ t('address_verify_login') }}</p>
			<account-login
				:account-providers="loginProviders"
				:return-path="route.fullPath"
				:sending="isVerifying"
				:asks-otp="otpAsked"
				@password="verifyAddress"
			/>
		</template>
	</div>
</template>

<style lang="scss" scoped>
.v-notice,
.intro {
	margin-block-end: 20px;
}
</style>
