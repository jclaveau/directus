<script setup lang="ts">
import { useHead } from '@unhead/vue';
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute } from 'vue-router';
import RegisterAddress
	from '@/routes/pending-address/components/register-address.vue';
import VerifyAddress from '@/routes/verify-email/verify-address.vue';
import { decodePendingToken } from '@/utils/pending-address';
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
const pendingToken = computed(() => readQueryToken('pending'));

const pendingAddress = computed(() => {
	if (!pendingToken.value) {
		return null;
	}

	try {
		return decodePendingToken(pendingToken.value);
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
			{{ pendingToken ? t('open_new_account') : t('reset_password') }}
		</h1>

		<template v-if="accountRegistered">
			<v-notice class="account-registered" type="success">
				{{ t('pending_address_registered', { address: pendingAddress!.address }) }}
			</v-notice>
			<v-button large to="/login">{{ t('sign_in') }}</v-button>
		</template>
		<register-address
			v-else-if="pendingAddress"
			:pending-token="pendingToken!"
			:pending-address="pendingAddress"
			@registered="accountRegistered = true"
		/>
		<v-notice v-else-if="pendingToken" type="danger">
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
