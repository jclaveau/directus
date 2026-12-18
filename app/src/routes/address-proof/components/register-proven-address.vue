<script setup lang="ts">
import api from '@/api';
import { useServerStore } from '@/stores/server';
import { describeApiError } from '@/utils/api-error';
import type { AddressProof } from '@/utils/address-proof';
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';

const props = defineProps<{
	proofToken: string;
	addressProof: AddressProof;
}>();

const emit = defineEmits<{
	registered: [];
}>();

const { t } = useI18n();

const serverStore = useServerStore();

const newPassword = ref<string | null>(null);
const registeringAddress = ref(false);
const errorText = ref<string | null>(null);

// An external login opens the new account, a mailed link has none
const needsPassword = computed(() => props.addressProof.identity === undefined);

const contactLink = computed(() => {
	return serverStore.info.contactAddress
		? `mailto:${encodeURIComponent(serverStore.info.contactAddress)}`
		: null;
});

async function registerProvenAddress() {
	registeringAddress.value = true;
	errorText.value = null;

	try {
		await api.post('/users/register/proven-address', {
			proof: props.proofToken,
			...needsPassword.value && { password: newPassword.value },
		});

		emit('registered');
	}
	catch (error) {
		errorText.value = describeApiError(error);
	}
	finally {
		registeringAddress.value = false;
	}
}
</script>

<template>
	<form class="register-proven-address" @submit.prevent="registerProvenAddress">
		<v-notice class="move-warning" type="warning">
			<div>
				<p>
					{{ t('register_proof_warning', { address: addressProof.address }) }}
				</p>
				<a v-if="contactLink" class="contact-link" :href="contactLink">
					{{ t('contact_administrator') }}
				</a>
			</div>
		</v-notice>

		<v-input
			v-if="needsPassword"
			v-model="newPassword"
			class="new-password"
			type="password"
			autocomplete="new-password"
			:placeholder="t('new_account_password')"
		/>

		<v-notice v-if="errorText" class="refusal" type="danger">
			{{ errorText }}
		</v-notice>

		<v-button
			class="confirm-register"
			type="submit"
			kind="danger"
			:disabled="needsPassword && !newPassword"
			:loading="registeringAddress"
			large
		>
			{{ t('open_new_account') }}
		</v-button>
	</form>
</template>

<style lang="scss" scoped>
.v-notice,
.v-input,
.v-button {
	margin-block-end: 20px;
}

.contact-link {
	text-decoration: underline;
}
</style>
