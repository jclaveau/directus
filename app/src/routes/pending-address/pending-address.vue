<script setup lang="ts">
import api from '@/api';
import { useUserStore } from '@/stores/user';
import { describeApiError, readApiError } from '@/utils/api-error';
import {
	askPendingClaim,
	decodePendingToken,
	forgetPendingToken,
	keepPendingToken,
	type PendingAddress,
	readPendingHash,
	readPendingToken,
	takePendingClaim,
} from '@/utils/pending-address';
import { providerLabel } from '@/utils/provider-labels';
import { useServerStore } from '@/stores/server';
import { useAppStore } from '@directus/stores';
import { useHead } from '@unhead/vue';
import { computed, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute, useRouter } from 'vue-router';
import AccountLogin from './components/account-login.vue';
import RegisterAddress from './components/register-address.vue';

const LOGIN_CODES = ['ACCOUNT_LOGIN_REQUIRED', 'REAUTHENTICATION_REQUIRED'];

const { t } = useI18n();

const route = useRoute();
const router = useRouter();
const appStore = useAppStore();
const serverStore = useServerStore();
const userStore = useUserStore();

const pendingToken = ref<string | null>(null);
const pendingAddress = ref<PendingAddress | null>(null);
const sending = ref(false);
const errorText = ref<string | null>(null);
const registerOpen = ref(false);
const outcome = ref<'claimed' | 'taken_back' | 'registered' | null>(null);

/** Whether the session stands for the account the proof needs */
const sessionFits = ref(appStore.authenticated);

const accountProviders = computed(() => pendingAddress.value?.providers ?? []);

const introText = computed(() => {
	if (pendingAddress.value === null) {
		return null;
	}

	const { address, identity, takeBackTo } = pendingAddress.value;

	if (takeBackTo !== undefined) {
		return t('pending_address_take_back', { address });
	}

	return identity === undefined
		? t('pending_address_claim', { address })
		: t('pending_address_claim_provider', {
				address,
				provider: providerLabel(serverStore.auth.providers, identity.kind),
			});
});

onMounted(async () => {
	const fragmentToken = readPendingHash(route.hash);

	if (fragmentToken !== null) {
		keepPendingToken(fragmentToken);
		await router.replace({ path: route.path });
	}

	pendingToken.value = readPendingToken();

	if (pendingToken.value === null) {
		return;
	}

	try {
		pendingAddress.value = decodePendingToken(pendingToken.value);
	}
	catch {
		forgetPendingToken();
		return;
	}

	// A login this page asked for confirms by itself. A link alone never does:
	// its sender would get their own login on the reader's account.
	if (takePendingClaim() && appStore.authenticated) {
		await confirmPending();
	}
});

async function confirmPending(accountPassword: string | null = null) {
	const takesBackAddress = pendingAddress.value?.takeBackTo !== undefined;

	const confirmPath = takesBackAddress
		? '/users/me/emails/take-back-unverified'
		: '/users/emails/claim';

	sending.value = true;
	errorText.value = null;

	try {
		await api.post(confirmPath, {
			pending: pendingToken.value,
			...accountPassword !== null && { password: accountPassword },
		});

		await closePending(takesBackAddress
			? 'taken_back'
			: 'claimed');
	}
	catch (error) {
		errorText.value = describeApiError(error);

		if (LOGIN_CODES.includes(readApiError(error)?.extensions?.code ?? '')) {
			sessionFits.value = false;
		}
	}
	finally {
		sending.value = false;
	}
}

async function closePending(
	pendingOutcome: 'claimed' | 'taken_back' | 'registered',
) {
	forgetPendingToken();
	outcome.value = pendingOutcome;

	// 175 A: an account waiting for an address is let in again
	if (appStore.hydrated) {
		await userStore.hydrate();
	}
}

useHead({
	title: t('pending_address_title'),
});
</script>

<template>
	<public-view>
		<h1 class="type-title">{{ t('pending_address_title') }}</h1>

		<template v-if="outcome">
			<v-notice class="outcome" type="success">
				{{ t(`pending_address_${outcome}`, { address: pendingAddress!.address }) }}
			</v-notice>
			<v-button
				class="leave"
				large
				:to="appStore.authenticated && outcome !== 'registered'
					? '/content'
					: '/login'"
			>
				{{ appStore.authenticated && outcome !== 'registered'
					? t('continue_label')
					: t('sign_in') }}
			</v-button>
		</template>

		<v-notice v-else-if="!pendingAddress" class="no-pending" type="danger">
			{{ t('errors.TOKEN_EXPIRED') }}
		</v-notice>

		<register-address
			v-else-if="registerOpen"
			:pending-token="pendingToken!"
			:pending-address="pendingAddress"
			@registered="closePending('registered')"
		/>

		<template v-else>
			<p class="intro">{{ introText }}</p>

			<v-notice v-if="errorText" class="refusal" type="warning">
				{{ errorText }}
			</v-notice>

			<v-button
				v-if="sessionFits"
				class="confirm-pending"
				:loading="sending"
				large
				@click="confirmPending()"
			>
				{{ pendingAddress.takeBackTo === undefined
					? t('confirm_address_claim')
					: t('confirm_address_take_back') }}
			</v-button>

			<account-login
				v-else
				:account-providers="pendingAddress.takeBackTo === undefined
					? accountProviders
					: []"
				return-path="/pending-address"
				:sending="sending"
				@password="confirmPending"
				@login="askPendingClaim"
			/>

			<v-button
				v-if="pendingAddress.canRegister"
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

.confirm-pending {
	margin-inline-end: 12px;
}
</style>
