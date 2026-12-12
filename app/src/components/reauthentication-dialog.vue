<script setup lang="ts">
import api from '@/api';
import { translateAPIError } from '@/lang';
import { useServerStore } from '@/stores/server';
import { describeApiError } from '@/utils/api-error';
import { getRootPath } from '@/utils/get-root-path';
import {
	REAUTHENTICATION_CHANNEL,
	pendingProof,
	settleReauthentication,
} from '@/utils/reauthentication';
import formatTitle from '@directus/format-title';
import { useEventListener } from '@vueuse/core';
import { computed, onUnmounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';

const PROVING_SSO_PROTOCOLS = ['oauth2', 'openid', 'saml'];

const { t } = useI18n();

const serverStore = useServerStore();

const typedPassword = ref<string | null>(null);
const provingPassword = ref(false);
const proofRefusal = ref<string | null>(null);
const identityKinds = ref<string[]>([]);

const proofAsked = computed(() => pendingProof.value !== null);

// 160 A: an SSO proof logs in with a provider the account has an identity of
const provingProviders = computed(() => {
	return serverStore.auth.providers
		.filter((provider) => {
			return PROVING_SSO_PROTOCOLS.includes(provider.protocol)
				&& identityKinds.value.includes(provider.name);
		})
		.map((provider) => {
			return {
				name: provider.name,
				label: provider.label || formatTitle(provider.name),
				icon: provider.icon ?? 'account_circle',
			};
		});
});

watch(proofAsked, async (askedNow) => {
	if (!askedNow) {
		return;
	}

	typedPassword.value = null;
	proofRefusal.value = null;

	try {
		const response = await api.get('/users/me', {
			params: { fields: ['identities.kind'] },
		});

		identityKinds.value = response.data.data.identities
			.map(({ kind }: { kind: string }) => kind);
	}
	catch (error) {
		identityKinds.value = [];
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
		await api.post('/auth/reauthenticate', { password: typedPassword.value });
		settleReauthentication(true);
	}
	catch (error) {
		proofRefusal.value = describeApiError(error);
	}
	finally {
		provingPassword.value = false;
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

				<form class="password-proof" @submit.prevent="provePassword">
					<v-input
						v-model="typedPassword"
						type="password"
						autocomplete="current-password"
						:placeholder="t('password')"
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
					class="submit-password"
					:disabled="!typedPassword"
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
.provider-proof {
	margin-block-start: 12px;
}

.proof-refusal {
	margin-block-start: 12px;
	color: var(--theme--danger);
}
</style>
