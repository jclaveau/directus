<script setup lang="ts">
import { EMAIL_AUTH_PROVIDER } from '@/constants';
import { useServerStore } from '@/stores/server';
import { useAppStore } from '@directus/stores';
import { useHead } from '@unhead/vue';
import { storeToRefs } from 'pinia';
import { computed, ref, unref } from 'vue';
import { useI18n } from 'vue-i18n';
import ContinueAs from './components/continue-as.vue';
import { LdapForm, LoginForm } from './components/login-form/';
import SsoLinks from './components/sso-links.vue';

withDefaults(
	defineProps<{
		logoutReason?: string | null;
	}>(),
	{
		logoutReason: null,
	},
);

const { t, te } = useI18n();

const appStore = useAppStore();
const serverStore = useServerStore();
const { auth, providerOptions } = storeToRefs(serverStore);

const initialProviderOption = unref(providerOptions)
	.find((option) => option.value === EMAIL_AUTH_PROVIDER)
	?? unref(providerOptions)[0];

const selectedProtocol = ref(initialProviderOption?.protocol);
const provider = ref(initialProviderOption?.value);

const providerSelect = computed({
	get() {
		return provider.value;
	},
	set(value: string) {
		provider.value = value;

		selectedProtocol.value = unref(auth).providers
			.find((provider) => provider.name === value)?.protocol;
	},
});

const authenticated = computed(() => appStore.authenticated);

// The link leads to a form: /register holds one for the email and ldap
// providers only (#622).
const hasRegistrationForm = computed(() => {
	return unref(auth).providers.some((authProvider) => {
		return (
			authProvider.name === EMAIL_AUTH_PROVIDER
			|| authProvider.protocol === 'ldap'
		) && authProvider.allowPublicRegistration === true;
	});
});

useHead({
	title: t('sign_in'),
});
</script>

<template>
	<public-view>
		<div class="header">
			<h1 class="type-title"><v-text-overflow :text="t('sign_in')" /></h1>
			<div v-if="!authenticated && providerOptions.length > 1" class="provider-select">
				<v-select v-model="providerSelect" inline :items="providerOptions" label />
			</div>
		</div>

		<continue-as v-if="authenticated" />

		<ldap-form v-else-if="selectedProtocol === 'ldap'" :provider="provider" />

		<login-form v-else-if="selectedProtocol === 'password'" :provider="provider" />

		<sso-links v-if="!authenticated" :providers="auth.providers" />

		<div v-if="!authenticated && hasRegistrationForm" class="registration-wrapper">
			{{ t('dont_have_an_account') }}
			<router-link to="/register" class="registration-link">
				{{ t('sign_up_now') }}
			</router-link>
		</div>

		<template #notice>
			<template v-if="authenticated">
				<v-icon name="lock_open" left />
				{{ t('authenticated') }}
			</template>
			<template v-else-if="logoutReason && te(`logoutReason.${logoutReason}`)">
				{{ t(`logoutReason.${logoutReason}`) }}
			</template>
			<template v-else>
				<v-icon name="lock" left />
				{{ t('not_authenticated') }}
			</template>
		</template>
	</public-view>
</template>

<style lang="scss" scoped>
h1 {
	overflow: hidden;
}

.registration-wrapper {
	margin-block-start: 3rem;
	display: flex;
	flex-wrap: wrap;
	justify-content: center;
	align-items: center;
	gap: 0.5rem;
	text-align: center;
	color: var(--theme--foreground-subdued);
}

.registration-link {
	color: var(--theme--foreground);
}

.header {
	display: flex;
	align-items: end;
	justify-content: space-between;
	margin-block-end: 20px;

	.type-title {
		margin-block-end: 0;
	}

	.provider-select {
		margin-block-end: 8px;
	}
}
</style>
