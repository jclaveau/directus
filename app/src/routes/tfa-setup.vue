<script setup lang="ts">
import api from '@/api';
import { useTFASetup } from '@/composables/use-tfa-setup';
import { router } from '@/router';
import { useUserStore } from '@/stores/user';
import { needsVerifiedContact } from '@/utils/needs-verified-contact';
import { notify } from '@/utils/notify';
import { unexpectedError } from '@/utils/unexpected-error';
import { useAppStore } from '@directus/stores';
import { User, UserEmail, UserIdentity } from '@directus/types';
import { useHead } from '@unhead/vue';
import { useEventListener } from '@vueuse/core';
import { nextTick, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';

const { t } = useI18n();
const appStore = useAppStore();
const userStore = useUserStore();

const inputOTP = ref<any>(null);

onMounted(() => {
	if (appStore.authenticated === false) {
		router.push('/login');
		return;
	}

	fetchContactAddress();
});

const verifiedContactNeeded = ref(false);
const unverifiedAddress = ref<string | null>(null);
const accountPath = ref<string>();
const sendingVerification = ref(false);

type ContactResponse = {
	id: string;
	emails: UserEmail[];
	identities: UserIdentity[];
};

async function fetchContactAddress() {
	try {
		const meResponse = await api.get('/users/me', {
			params: {
				fields: [
					'id',
					'emails.id',
					'emails.address',
					'emails.contact',
					'identities.email',
				],
			},
		});

		const contactAccount: ContactResponse = meResponse.data.data;
		const contactEmail = contactAccount.emails.find(({ contact }) => contact);

		const neededBefore = verifiedContactNeeded.value;

		verifiedContactNeeded.value = needsVerifiedContact(contactAccount);
		accountPath.value = `/users/${contactAccount.id}`;

		unverifiedAddress.value = verifiedContactNeeded.value
			? contactEmail?.address ?? null
			: null;

		// 333 A: the router opens and closes the account page by the store's rows
		if (neededBefore || verifiedContactNeeded.value) {
			await userStore.hydrate();
		}
	}
	catch (fetchError) {
		unexpectedError(fetchError);
	}
}

// 329 A: the mailed link opens in another tab
useEventListener(document, 'visibilitychange', () => {
	if (document.visibilityState === 'visible' && verifiedContactNeeded.value) {
		fetchContactAddress();
	}
});

async function sendVerification() {
	const addressToVerify = unverifiedAddress.value;
	sendingVerification.value = true;

	try {
		await api.post('/users/me/emails', { address: addressToVerify });
		notify({ title: t('verification_mail_sent', { address: addressToVerify }) });
	}
	catch (sendError) {
		unexpectedError(sendError);
	}
	finally {
		sendingVerification.value = false;
	}
}

const { generateTFA, enableTFA, loading, password, tfaEnabled, tfaGenerated, secret, otp, error, canvasID } =
	useTFASetup(false);

watch(
	() => tfaGenerated.value,
	async (generated) => {
		if (generated) {
			await nextTick();
			(inputOTP.value.$el as HTMLElement).querySelector('input')!.focus();
		}
	},
);

async function enable() {
	await enableTFA();

	if (error.value === null) {
		const redirectQuery = router.currentRoute.value.query.redirect as string;
		router.push(redirectQuery || (userStore.currentUser as User)?.last_page || '/login');
	} else {
		(inputOTP.value.$el as HTMLElement).querySelector('input')!.focus();
	}
}

useHead({
	title: t('tfa_setup'),
});
</script>

<template>
	<public-view>
		<div class="header">
			<h1 class="type-title">{{ t('tfa_setup') }}</h1>
		</div>

		<v-notice v-if="verifiedContactNeeded" type="warning">
			<div>
				<p v-if="unverifiedAddress">
					{{ t('tfa_verify_contact_address', { address: unverifiedAddress }) }}
				</p>
				<p v-else>{{ t('tfa_add_contact_address') }}</p>
				<v-button
					v-if="unverifiedAddress"
					class="send-verification"
					small
					:loading="sendingVerification"
					@click="sendVerification"
				>
					{{ t('send_verification_mail') }}
				</v-button>
				<v-button class="account-page" small secondary :to="accountPath">
					{{ t('open_account_page') }}
				</v-button>
			</div>
		</v-notice>

		<form v-if="tfaEnabled === false && tfaGenerated === false && loading === false" @submit.prevent="generateTFA">
			<div class="title">
				{{ t('enter_password_to_enable_tfa') }}
			</div>
			<div>
				<v-input v-model="password" :nullable="false" type="password" :placeholder="t('password')" autofocus />

				<v-error v-if="error" :error="error" />
			</div>
			<v-button type="submit" :loading="loading">{{ t('next') }}</v-button>
		</form>

		<v-progress-circular v-else-if="loading === true" class="loader" indeterminate />

		<div v-show="tfaEnabled === false && tfaGenerated === true && loading === false">
			<form @submit.prevent="enable">
				<div class="title">
					{{ t('tfa_scan_code') }}
				</div>
				<div>
					<canvas :id="canvasID" class="qr" />
					<output class="secret">{{ secret }}</output>
					<v-input ref="inputOTP" v-model="otp" type="text" :placeholder="t('otp')" :nullable="false" />
					<v-error v-if="error" :error="error" />
				</div>
				<v-button type="submit" :disabled="otp.length !== 6" @click="enable">{{ t('done') }}</v-button>
			</form>
		</div>

		<template #notice>
			<v-icon name="lock" left />
			{{ t('not_authenticated') }}
		</template>
	</public-view>
</template>

<style lang="scss" scoped>
h1 {
	margin-block-end: 20px;
}

.v-input,
.v-notice,
.v-error {
	margin-block-end: 20px;
}

.title {
	margin-block-end: 10px;
	font-weight: 600;
}

.send-verification,
.account-page {
	margin-block-start: 10px;
}

.send-verification {
	margin-inline-end: 10px;
}

.qr {
	display: block;
	margin: 0 auto;
}

.secret {
	display: block;
	margin: 0 auto 16px;
	color: var(--theme--foreground-subdued);
	font-family: var(--theme--fonts--monospace--font-family);
	letter-spacing: 2.6px;
	text-align: center;
}
</style>
