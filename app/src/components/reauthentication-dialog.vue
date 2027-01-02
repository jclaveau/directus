<script setup lang="ts">
import api from '@/api';
import { translateAPIError } from '@/lang';
import { useServerStore } from '@/stores/server';
import { describeApiError, readApiError } from '@/utils/api-error';
import { getRootPath } from '@/utils/get-root-path';
import { describeProvider } from '@/utils/provider-labels';
import {
	REAUTHENTICATION_CHANNEL,
	pendingProof,
	settleReauthentication,
} from '@/utils/reauthentication';
import { MAIL_LINK_IDENTITY_KIND } from '@directus/utils';
import { useEventListener } from '@vueuse/core';
import { computed, onUnmounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';

// 14 A: an OAuth2 provider dates no login (4 A), so it never proves
const PROVING_SSO_PROTOCOLS = ['openid', 'saml'];

const { t } = useI18n();

const serverStore = useServerStore();

const typedPassword = ref<string | null>(null);
// 453 A: an account with TFA proves its user with its OTP too, asked once
// the password alone was refused for it, as on the login form
const otpAsked = ref(false);
const typedOtp = ref<string | null>(null);
const provingPassword = ref(false);
const proofRefusal = ref<string | null>(null);
const identityKinds = ref<string[]>([]);
// 13 A: an account with no password proves nothing by one, a mail sets it
const passwordMissing = ref(false);
const contactAddress = ref<string | null>(null);
const requestingPassword = ref(false);
const passwordRequestSent = ref(false);

const proofAsked = computed(() => pendingProof.value !== null);

// 160 A: an SSO proof logs in with a provider the account has an identity of
const provingProviders = computed(() => {
	return serverStore.auth.providers
		.filter((provider) => {
			return PROVING_SSO_PROTOCOLS.includes(provider.protocol)
				&& identityKinds.value.includes(provider.name);
		})
		.map(describeProvider);
});

watch(proofAsked, async (askedNow) => {
	if (!askedNow) {
		return;
	}

	typedPassword.value = null;
	otpAsked.value = false;
	typedOtp.value = null;
	proofRefusal.value = null;
	passwordRequestSent.value = false;

	try {
		const meResponse = await api.get('/users/me', {
			params: { fields: ['identities.kind', 'password', 'contact_email'] },
		});

		// 14 A: a mail-link identity is no login to prove the account by
		identityKinds.value = meResponse.data.data.identities
			.map(({ kind }: { kind: string }) => kind)
			.filter((kind: string) => kind !== MAIL_LINK_IDENTITY_KIND);

		passwordMissing.value = meResponse.data.data.password === null;
		contactAddress.value = meResponse.data.data.contact_email ?? null;
	}
	catch (error) {
		identityKinds.value = [];
		passwordMissing.value = false;
		proofRefusal.value = describeApiError(error);
	}
});

const proofChannel = new BroadcastChannel(REAUTHENTICATION_CHANNEL);

// The SSO proof's popup tells its result from the `reauthenticated` route
useEventListener(
	proofChannel,
	'message',
	(event: MessageEvent<{ refusalCode: string | null }>) => {
		if (!proofAsked.value) {
			return;
		}

		if (event.data.refusalCode === null) {
			settleReauthentication(true);
		}
		else {
			proofRefusal.value = translateAPIError(event.data.refusalCode);
		}
	},
);

onUnmounted(() => proofChannel.close());

async function provePassword() {
	// Enter pressed again while the first proof is on its way
	if (provingPassword.value || !typedPassword.value) {
		return;
	}

	provingPassword.value = true;
	proofRefusal.value = null;

	try {
		const proofPayload = otpAsked.value
			? { password: typedPassword.value, otp: typedOtp.value }
			: { password: typedPassword.value };

		await api.post('/auth/reauthenticate', proofPayload);
		settleReauthentication(true);
	}
	catch (error) {
		const otpFirstAsked = !otpAsked.value
			&& readApiError(error)?.extensions?.code === 'INVALID_OTP';

		if (otpFirstAsked) {
			otpAsked.value = true;
		}
		else {
			proofRefusal.value = describeApiError(error);
		}
	}
	finally {
		provingPassword.value = false;
	}
}

async function requestPassword() {
	if (requestingPassword.value) {
		return;
	}

	requestingPassword.value = true;
	proofRefusal.value = null;

	try {
		await api.post('/auth/password/request', { email: contactAddress.value });
		passwordRequestSent.value = true;
	}
	catch (error) {
		proofRefusal.value = describeApiError(error);
	}
	finally {
		requestingPassword.value = false;
	}
}

function proveWithProvider(providerName: string) {
	proofRefusal.value = null;

	const proofUrl = new URL(window.location.origin);
	proofUrl.pathname = `${getRootPath()}auth/reauthenticate/${providerName}`;
	proofUrl.searchParams.set('redirect', `${getRootPath()}admin/reauthenticated`);

	const openedPopup = window.open(
		proofUrl.toString(),
		REAUTHENTICATION_CHANNEL,
		'popup',
	);

	if (openedPopup === null) {
		proofRefusal.value = t('reauthentication_popup_blocked');
	}
}
</script>

<template>
	<v-dialog :model-value="proofAsked" @esc="settleReauthentication(false)">
		<v-card>
			<v-card-title>{{ t('reauthentication_title') }}</v-card-title>

			<v-card-text>
				<p>{{ t('reauthentication_copy') }}</p>

				<template v-if="passwordMissing">
					<v-notice class="password-missing" type="warning">
						{{ t('reauthentication_password_missing') }}
					</v-notice>

					<v-button
						class="request-password"
						secondary
						full-width
						:loading="requestingPassword"
						@click="requestPassword"
					>
						{{ t('reauthentication_password_request') }}
					</v-button>

					<p v-if="passwordRequestSent" class="password-request-sent">
						{{ t('password_reset_sent') }}
					</p>
				</template>

				<form v-else class="password-proof" @submit.prevent="provePassword">
					<v-input
						v-model="typedPassword"
						type="password"
						autocomplete="current-password"
						:placeholder="t('password')"
						autofocus
					/>

					<v-input
						v-if="otpAsked"
						v-model="typedOtp"
						class="otp-proof"
						type="text"
						autocomplete="one-time-code"
						:placeholder="t('otp')"
						autofocus
					/>
				</form>

				<v-button
					v-for="provider in provingProviders"
					:key="provider.name"
					class="provider-proof"
					secondary
					full-width
					@click="proveWithProvider(provider.name)"
				>
					<v-icon :name="provider.icon" left />
					{{ t('log_in_with', { provider: provider.label }) }}
				</v-button>

				<p v-if="proofRefusal" class="proof-refusal">{{ proofRefusal }}</p>
			</v-card-text>

			<v-card-actions>
				<v-button
					class="cancel-proof"
					secondary
					@click="settleReauthentication(false)"
				>
					{{ t('cancel') }}
				</v-button>
				<v-button
					v-if="!passwordMissing"
					class="submit-password"
					:disabled="!typedPassword || (otpAsked && !typedOtp)"
					:loading="provingPassword"
					@click="provePassword"
				>
					{{ t('reauthentication_confirm') }}
				</v-button>
			</v-card-actions>
		</v-card>
	</v-dialog>
</template>

<style lang="scss" scoped>
.password-proof,
.otp-proof,
.password-missing,
.request-password,
.password-request-sent,
.provider-proof {
	margin-block-start: 12px;
}

.proof-refusal {
	margin-block-start: 12px;
	color: var(--theme--danger);
}
</style>
