<script setup lang="ts">
import { useHead } from '@unhead/vue';
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute } from 'vue-router';
import RegisterProvenAddress
	from '@/routes/address-proof/components/register-proven-address.vue';
import VerifyAddress from '@/routes/verify-email/verify-address.vue';
import { decodeProofToken } from '@/utils/address-proof';
import RequestForm from './request.vue';
import ResetForm from './reset.vue';

const { t } = useI18n();

const route = useRoute();

const resetToken = computed(() => (Array.isArray(route.query.token) ? route.query.token[0] : route.query.token));

const accountProven = ref(false);
const accountRegistered = ref(false);

/** 173.3 A: the account is logged in to before its password is reset */
const verifyToken = computed(() => readQueryToken('verify'));

/** 187 A: the mail's "not my account" link opens a new one */
const proofToken = computed(() => readQueryToken('proof'));

const addressProof = computed(() => {
	if (!proofToken.value) {
		return null;
	}

	try {
		return decodeProofToken(proofToken.value);
	}
	catch {
		return null;
	}
});

function readQueryToken(queryName: string) {
	const queryValue = route.query[queryName];

	return Array.isArray(queryValue)
		? queryValue[0]
		: queryValue;
}

useHead({
	title: t('reset_password'),
});
</script>

<template>
	<public-view>
		<h1 class="type-title">
			{{ proofToken ? t('open_new_account') : t('reset_password') }}
		</h1>

		<template v-if="accountRegistered">
			<v-notice class="account-registered" type="success">
				{{ t('address_proof_registered', { address: addressProof!.address }) }}
			</v-notice>
			<v-button large to="/login">{{ t('sign_in') }}</v-button>
		</template>
		<register-proven-address
			v-else-if="addressProof"
			:proof-token="proofToken!"
			:address-proof="addressProof"
			@registered="accountRegistered = true"
		/>
		<v-notice v-else-if="proofToken" type="danger">
			{{ t('errors.INVALID_TOKEN') }}
		</v-notice>
		<verify-address
			v-else-if="verifyToken && resetToken && !accountProven"
			:token="verifyToken"
			@verified="accountProven = true"
		/>
		<request-form v-else-if="!resetToken" />
		<reset-form v-else :token="resetToken" />

		<template #notice>
			<v-icon name="lock" left />
			{{ t('not_authenticated') }}
		</template>
	</public-view>
</template>

<style lang="scss" scoped>
h1,
.v-notice {
	margin-block-end: 20px;
}
</style>
