<script setup lang="ts">
import { EMAIL_AUTH_PROVIDER } from '@/constants';
import { useServerStore } from '@/stores/server';
import { useAppStore } from '@directus/stores';
import { useHead } from '@unhead/vue';
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import SsoLinks from '@/routes/login/components/sso-links.vue';
import RegisterForm from './register-form.vue';
import RegisterLdapForm from './register-ldap-form.vue';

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
const authenticated = computed(() => appStore.authenticated);
const wasSuccessful = ref(false);
const requiresEmailVerification = computed(() => serverStore.info.project?.public_registration_verify_email);

const isEmailRegistrationOpen = computed(() => {
	return serverStore.auth.providers.some((provider) => {
		return provider.name === EMAIL_AUTH_PROVIDER
			&& provider.allowPublicRegistration === true;
	});
});

const registeringLdapProviders = computed(() => {
	return serverStore.auth.providers.filter((provider) => {
		return provider.protocol === 'ldap' && provider.allowPublicRegistration === true;
	});
});

useHead({
	title: t('register'),
});
</script>

<template>
	<public-view>
		<div class="header">
			<h1 class="type-title">{{ wasSuccessful ? t('registration_successful_headline') : t('register') }}</h1>
		</div>

		<div v-if="wasSuccessful" class="after-success">
			<div
				v-md="
					requiresEmailVerification ? t('registration_successful_check_email_note') : t('registration_successful_note')
				"
			></div>
			<v-button large to="/login">{{ t('sign_in') }}</v-button>
		</div>

		<register-form
			v-else-if="isEmailRegistrationOpen"
			@was-successful="wasSuccessful = $event"
		/>

		<sso-links
			v-if="wasSuccessful === false && authenticated === false"
			:providers="serverStore.auth.providers"
			sso-purpose="register"
		/>

		<template v-if="wasSuccessful === false && authenticated === false">
			<register-ldap-form
				v-for="provider in registeringLdapProviders"
				:key="provider.name"
				:provider="provider.name"
				:label="provider.label || provider.name"
			/>
		</template>

		<div v-if="wasSuccessful == false" class="login-wrapper">
			{{ t('already_have_an_account') }}
			<router-link to="/login" class="login-link">
				{{ t('sign_in') }}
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
	margin-block-end: 20px;
}

.login {
	color: var(--theme--foreground-subdued);
	transition: color var(--fast) var(--transition);

	&:hover {
		color: var(--theme--foreground);
	}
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

.login-wrapper {
	margin-block-start: 3rem;
	display: flex;
	flex-wrap: wrap;
	justify-content: center;
	align-items: center;
	gap: 0.5rem;
	text-align: center;
	color: var(--theme--foreground-subdued);
}

.login-link {
	color: var(--theme--foreground);
}

.after-success {
	display: flex;
	flex-direction: column;
	gap: 20px;
}
</style>
