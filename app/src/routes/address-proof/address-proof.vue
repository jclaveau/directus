<script setup lang="ts">
import api from '@/api';
import { useUserStore } from '@/stores/user';
import { describeApiError, readApiError } from '@/utils/api-error';
import {
	clearProofToken,
	decodeProofToken,
	readProofHash,
	retrieveProofClaim,
	retrieveProofToken,
	storeProofClaim,
	storeProofToken,
	type AddressProof,
} from '@/utils/address-proof';
import { toProviderLabel } from '@/utils/provider-labels';
import { useServerStore } from '@/stores/server';
import { useAppStore } from '@directus/stores';
import { useHead } from '@unhead/vue';
import { computed, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute, useRouter } from 'vue-router';
import AccountLogin from './components/account-login.vue';
import RegisterProvenAddress from './components/register-proven-address.vue';

const LOGIN_CODES = ['ACCOUNT_LOGIN_REQUIRED', 'REAUTHENTICATION_REQUIRED'];

const { t } = useI18n();

const route = useRoute();
const router = useRouter();
const appStore = useAppStore();
const serverStore = useServerStore();
const userStore = useUserStore();

const proofToken = ref<string | null>(null);
const addressProof = ref<AddressProof | null>(null);
const isSending = ref(false);
const errorText = ref<string | null>(null);
const registerOpen = ref(false);
const shownOutcome = ref<'claimed' | 'taken_back' | 'registered' | null>(null);
// 462 A: asked once the password alone was refused for it
const otpAsked = ref(false);

/** Whether the session stands for the account the proof needs */
const sessionFits = ref(appStore.authenticated);

const accountProviders = computed(() => addressProof.value?.providers ?? []);

const introText = computed(() => {
	if (addressProof.value === null) {
		return null;
	}

	const { address, identity, takeBackTo } = addressProof.value;

	if (takeBackTo !== undefined) {
		return t('address_proof_take_back', { address });
	}

	return identity === undefined
		? t('address_proof_claim', { address })
		: t('address_proof_claim_provider', {
				address,
				provider: toProviderLabel(serverStore.auth.providers, identity.kind),
			});
});

onMounted(async () => {
	const fragmentToken = readProofHash(route.hash);

	if (fragmentToken !== null) {
		storeProofToken(fragmentToken);
		await router.replace({ path: route.path });
	}

	proofToken.value = retrieveProofToken();

	if (proofToken.value === null) {
		return;
	}

	try {
		addressProof.value = decodeProofToken(proofToken.value);
	}
	catch {
		clearProofToken();
		return;
	}

	// A login this page asked for confirms by itself. A link alone never does:
	// its sender would get their own login on the reader's account.
	if (retrieveProofClaim() && appStore.authenticated) {
		await confirmProof();
	}
});

async function confirmProof(
	accountPassword: string | null = null,
	accountOtp: string | null = null,
) {
	const takesBackAddress = addressProof.value?.takeBackTo !== undefined;

	const confirmPath = takesBackAddress
		? '/users/me/emails/take-back-unverified'
		: '/users/emails/verify-proven';

	isSending.value = true;
	errorText.value = null;

	try {
		await api.post(confirmPath, {
			proof: proofToken.value,
			...accountPassword !== null && { password: accountPassword },
			...accountOtp !== null && { otp: accountOtp },
		});

		await closeProof(takesBackAddress
			? 'taken_back'
			: 'claimed');
	}
	catch (error) {
		const errorCode = readApiError(error)?.extensions?.code;

		if (!otpAsked.value && errorCode === 'INVALID_OTP') {
			otpAsked.value = true;
			return;
		}

		errorText.value = describeApiError(error);

		if (LOGIN_CODES.includes(errorCode ?? '')) {
			sessionFits.value = false;
		}
	}
	finally {
		isSending.value = false;
	}
}

async function closeProof(
	proofOutcome: 'claimed' | 'taken_back' | 'registered',
) {
	clearProofToken();
	shownOutcome.value = proofOutcome;

	// 175 A: an account waiting for an address is let in again
	if (appStore.hydrated) {
		await userStore.hydrate();
	}
}

useHead({
	title: t('address_proof_title'),
});
</script>

<template>
	<public-view>
		<h1 class="type-title">{{ t('address_proof_title') }}</h1>

		<template v-if="shownOutcome">
			<v-notice class="outcome" type="success">
				{{ t(`address_proof_${shownOutcome}`, { address: addressProof!.address }) }}
			</v-notice>
			<v-button
				class="leave"
				large
				:to="appStore.authenticated && shownOutcome !== 'registered'
					? '/content'
					: '/login'"
			>
				{{ appStore.authenticated && shownOutcome !== 'registered'
					? t('continue_label')
					: t('sign_in') }}
			</v-button>
		</template>

		<v-notice v-else-if="!addressProof" class="no-proof" type="danger">
			{{ t('errors.TOKEN_EXPIRED') }}
		</v-notice>

		<register-proven-address
			v-else-if="registerOpen"
			:proof-token="proofToken!"
			:address-proof="addressProof"
			@registered="closeProof('registered')"
		/>

		<template v-else>
			<p class="intro">{{ introText }}</p>

			<v-notice v-if="errorText" class="refusal" type="warning">
				{{ errorText }}
			</v-notice>

			<v-button
				v-if="sessionFits"
				class="confirm-proof"
				:loading="isSending"
				large
				@click="confirmProof()"
			>
				{{ addressProof.takeBackTo === undefined
					? t('confirm_address_claim')
					: t('confirm_address_take_back') }}
			</v-button>

			<account-login
				v-else
				:account-providers="addressProof.takeBackTo === undefined
					? accountProviders
					: []"
				return-path="/address-proof"
				:sending="isSending"
				:asks-otp="otpAsked"
				@password="confirmProof"
				@login="storeProofClaim"
			/>

			<v-button
				v-if="addressProof.canRegister"
				class="open-register"
				secondary
				large
				@click="registerOpen = true"
			>
				{{ t('open_new_account') }}
			</v-button>
		</template>
	</public-view>
</template>

<style lang="scss" scoped>
h1,
.intro,
.v-notice,
.v-button {
	margin-block-end: 20px;
}

.confirm-proof {
	margin-inline-end: 12px;
}
</style>
