<script setup lang="ts">
import { logout } from '@/auth';
import { useServerStore } from '@/stores/server';
import { listPasswordProviders } from '@/utils/provider-labels';
import { useAppStore } from '@directus/stores';
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRouter } from 'vue-router';

const props = defineProps<{
	/** The providers the account logs in with */
	accountProviders: string[];
	/** The page the login comes back to */
	returnPath: string;
	sending: boolean;
	/** 462 A: an account with TFA sends its OTP beside its password */
	asksOtp?: boolean;
}>();

const emit = defineEmits<{
	password: [accountPassword: string, accountOtp: string | null];
	login: [];
}>();

const { t } = useI18n();

const router = useRouter();
const appStore = useAppStore();
const serverStore = useServerStore();

const accountPassword = ref<string | null>(null);
const accountOtp = ref<string | null>(null);

// An account waiting for its first verification can't log in: its password
// is sent with the link instead
const takesPassword = computed(() => {
	const passwordProviders = listPasswordProviders(serverStore.auth.providers);

	return props.accountProviders.some((providerName) => {
		return passwordProviders.includes(providerName);
	});
});

function sendPassword() {
	if (!accountPassword.value || (props.asksOtp && !accountOtp.value)) {
		return;
	}

	emit('password', accountPassword.value, props.asksOtp
		? accountOtp.value
		: null);
}

async function openLogin() {
	emit('login');

	// The session of another account, or one opened too long ago
	if (appStore.authenticated) {
		await logout({ navigate: false });
	}

	await router.push({ path: '/login', query: { redirect: props.returnPath } });
}
</script>

<template>
	<form class="account-login" @submit.prevent="sendPassword">
		<template v-if="takesPassword">
			<v-input
				v-model="accountPassword"
				class="account-password"
				type="password"
				autocomplete="current-password"
				:placeholder="t('account_password')"
			/>
			<v-input
				v-if="asksOtp"
				v-model="accountOtp"
				class="account-otp"
				type="text"
				autocomplete="one-time-code"
				:placeholder="t('otp')"
				autofocus
			/>
			<v-button
				class="send-password"
				type="submit"
				:disabled="!accountPassword || (asksOtp && !accountOtp)"
				:loading="sending"
				large
			>
				{{ t('confirm_with_password') }}
			</v-button>
		</template>

		<v-button class="open-login" secondary large @click="openLogin">
			{{ t('log_in_to_account') }}
		</v-button>
	</form>
</template>

<style lang="scss" scoped>
.account-password,
.account-otp,
.v-button {
	margin-block-end: 20px;
}

.send-password {
	margin-inline-end: 12px;
}
</style>
