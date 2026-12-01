<script setup lang="ts">
import api from '@/api';
import { useServerStore } from '@/stores/server';
import { getRootPath } from '@/utils/get-root-path';
import { notify } from '@/utils/notify';
import { unexpectedError } from '@/utils/unexpected-error';
import { findFirstIdentity } from '@directus/utils';
import formatTitle from '@directus/format-title';
import type { UserIdentity } from '@directus/types';
import { computed, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';

type ShownIdentity = Pick<
	UserIdentity,
	| 'id'
	| 'kind'
	| 'value'
	| 'provider_email'
	| 'verified'
	| 'primary'
	| 'date_created'
>;

const EMAIL_IDENTITY_KIND = 'email';

const LINKING_SSO_PROTOCOLS = ['oauth2', 'openid', 'saml'];

const { t } = useI18n();

const serverStore = useServerStore();

const userIdentities = ref<ShownIdentity[]>([]);
const removingIdentityId = ref<string | null>(null);
const verifyingIdentityId = ref<string | null>(null);
const pendingRemoval = ref<ShownIdentity | null>(null);
const typedConfirmation = ref<string | null>(null);
const ldapLinkProvider = ref<string | null>(null);
const ldapIdentifier = ref<string | null>(null);
const ldapPassword = ref<string | null>(null);
const addingEmail = ref(false);
const addedEmail = ref<string | null>(null);
const savingIdentity = ref(false);

const firstIdentityId = computed(() => {
	return findFirstIdentity(userIdentities.value)?.id ?? null;
});

// The account's last identity can't be removed
const hasRemovableIdentity = computed(() => userIdentities.value.length > 1);

const linkingProviders = computed(() => {
	return serverStore.auth.providers
		.filter((provider) => LINKING_SSO_PROTOCOLS.includes(provider.protocol))
		.map((provider) => {
			const linkUrl = new URL(window.location.origin);
			linkUrl.pathname = `${getRootPath()}users/me/identities/${provider.name}`;
			linkUrl.searchParams.set('redirect', window.location.href);

			return {
				name: provider.name,
				label: provider.label || formatTitle(provider.name),
				icon: provider.icon ?? 'account_circle',
				link: linkUrl.toString(),
			};
		});
});

// Point 17.1 A: an LDAP identity links through a form, not a redirect
const ldapProviders = computed(() => {
	return serverStore.auth.providers
		.filter((provider) => provider.protocol === 'ldap')
		.map((provider) => {
			return {
				name: provider.name,
				label: provider.label || formatTitle(provider.name),
				icon: provider.icon ?? 'account_circle',
			};
		});
});

const removalAddress = computed(() => {
	if (pendingRemoval.value === null) {
		return null;
	}

	return pendingRemoval.value.provider_email
		?? pendingRemoval.value.value
		?? identityKindName(pendingRemoval.value.kind);
});

onMounted(fetchIdentities);

function identityIcon(identityKind: string) {
	return identityKind === EMAIL_IDENTITY_KIND
		? 'alternate_email'
		: 'account_circle';
}

function identityKindName(identityKind: string) {
	return identityKind === EMAIL_IDENTITY_KIND
		? t('email')
		: formatTitle(identityKind);
}

async function fetchIdentities() {
	try {
		const response = await api.get('/users/me', {
			params: {
				fields: [
					'identities.id',
					'identities.kind',
					'identities.value',
					'identities.provider_email',
					'identities.verified',
					'identities.primary',
					'identities.date_created',
				],
			},
		});

		userIdentities.value = response.data.data.identities;
	}
	catch (error) {
		unexpectedError(error);
	}
}

// Point 17.2 A: a removal logs out the sessions the identity opened, so the
// user types its address first
function askRemoval(userIdentity: ShownIdentity) {
	pendingRemoval.value = userIdentity;
	typedConfirmation.value = null;
}

async function removeIdentity() {
	if (pendingRemoval.value === null) {
		return;
	}

	const identityId = pendingRemoval.value.id;
	removingIdentityId.value = identityId;

	try {
		await api.delete(`/users/me/identities/${identityId}`);
		pendingRemoval.value = null;
		await fetchIdentities();
	}
	catch (error) {
		unexpectedError(error);
	}
	finally {
		removingIdentityId.value = null;
	}
}

async function setPrimaryIdentity(identityId: string) {
	try {
		await api.patch(`/users/me/identities/${identityId}`, { primary: true });
		await fetchIdentities();
	}
	catch (error) {
		unexpectedError(error);
	}
}

// Ruling 7 A: an unverified address is mailed the token verifying it
async function requestVerification(userIdentity: ShownIdentity) {
	verifyingIdentityId.value = userIdentity.id;

	try {
		await api.post(`/users/me/identities/${userIdentity.id}/verify`);

		notify({
			title: t('verification_mail_sent', { address: userIdentity.value }),
		});
	}
	catch (error) {
		unexpectedError(error);
	}
	finally {
		verifyingIdentityId.value = null;
	}
}

function openLdapLink(providerName: string) {
	ldapLinkProvider.value = providerName;
	ldapIdentifier.value = null;
	ldapPassword.value = null;
}

async function linkLdapIdentity() {
	savingIdentity.value = true;

	try {
		await api.post(`/users/me/identities/${ldapLinkProvider.value}`, {
			identifier: ldapIdentifier.value,
			password: ldapPassword.value,
		});

		ldapLinkProvider.value = null;
		await fetchIdentities();
	}
	catch (error) {
		unexpectedError(error);
	}
	finally {
		savingIdentity.value = false;
	}
}

function openEmailAdd() {
	addingEmail.value = true;
	addedEmail.value = null;
}

async function addEmailIdentity() {
	savingIdentity.value = true;

	try {
		await api.post('/users/me/identities', {
			kind: EMAIL_IDENTITY_KIND,
			value: addedEmail.value,
		});

		addingEmail.value = false;
		await fetchIdentities();
	}
	catch (error) {
		unexpectedError(error);
	}
	finally {
		savingIdentity.value = false;
	}
}
</script>

<template>
	<div class="user-identities">
		<p class="type-label">{{ t('fields.directus_users.identities') }}</p>

		<div
			v-for="userIdentity in userIdentities"
			:key="userIdentity.id"
			class="identity"
			:data-identity="userIdentity.id"
		>
			<v-icon :name="identityIcon(userIdentity.kind)" small />
			<span class="kind">{{ identityKindName(userIdentity.kind) }}</span>
			<span v-if="userIdentity.value" class="value">{{ userIdentity.value }}</span>
			<span v-else class="value hidden">{{ t('hidden') }}</span>
			<v-chip
				v-if="userIdentity.id === firstIdentityId"
				class="primary"
				small
			>
				{{ t('primary') }}
			</v-chip>
			<v-chip v-if="userIdentity.verified" class="verified" small>
				{{ t('verified') }}
			</v-chip>
			<v-button
				v-else-if="userIdentity.kind === EMAIL_IDENTITY_KIND"
				class="verify"
				x-small
				secondary
				:loading="verifyingIdentityId === userIdentity.id"
				@click="requestVerification(userIdentity)"
			>
				{{ t('verify_identity') }}
			</v-button>
			<v-button
				v-if="userIdentity.id !== firstIdentityId"
				v-tooltip="t('set_primary_identity')"
				class="set-primary"
				icon
				x-small
				secondary
				@click="setPrimaryIdentity(userIdentity.id)"
			>
				<v-icon name="star" small />
			</v-button>
			<v-button
				v-if="hasRemovableIdentity"
				v-tooltip="t('remove')"
				class="remove"
				icon
				x-small
				secondary
				:loading="removingIdentityId === userIdentity.id"
				@click="askRemoval(userIdentity)"
			>
				<v-icon name="close" small />
			</v-button>
		</div>

		<div v-if="pendingRemoval" class="remove-confirm">
			<p>{{ t('remove_identity_confirm', { address: removalAddress }) }}</p>
			<v-input v-model="typedConfirmation" class="typed-address" autofocus />
			<v-button secondary small @click="pendingRemoval = null">
				{{ t('cancel') }}
			</v-button>
			<v-button
				class="confirm-remove"
				kind="danger"
				small
				:disabled="typedConfirmation !== removalAddress"
				:loading="removingIdentityId !== null"
				@click="removeIdentity"
			>
				{{ t('remove') }}
			</v-button>
		</div>

		<form
			v-if="ldapLinkProvider"
			class="ldap-link"
			@submit.prevent="linkLdapIdentity"
		>
			<v-input
				v-model="ldapIdentifier"
				class="ldap-identifier"
				:placeholder="t('identifier')"
			/>
			<v-input
				v-model="ldapPassword"
				class="ldap-password"
				type="password"
				:placeholder="t('password')"
			/>
			<v-button secondary small @click="ldapLinkProvider = null">
				{{ t('cancel') }}
			</v-button>
			<v-button class="submit-ldap" type="submit" small :loading="savingIdentity">
				{{ t('submit') }}
			</v-button>
		</form>

		<form v-if="addingEmail" class="email-add" @submit.prevent="addEmailIdentity">
			<v-input
				v-model="addedEmail"
				class="added-email"
				type="email"
				:placeholder="t('email')"
			/>
			<v-button secondary small @click="addingEmail = false">
				{{ t('cancel') }}
			</v-button>
			<v-button class="submit-email" type="submit" small :loading="savingIdentity">
				{{ t('save') }}
			</v-button>
		</form>

		<div class="linking-providers">
			<v-button class="add-email" secondary small @click="openEmailAdd">
				<v-icon name="alternate_email" left small />
				{{ t('add_email_identity') }}
			</v-button>
			<v-button
				v-for="provider in linkingProviders"
				:key="provider.name"
				class="link-provider"
				:href="provider.link"
				secondary
				small
			>
				<v-icon :name="provider.icon" left small />
				{{ t('link_identity_with', { provider: provider.label }) }}
			</v-button>
			<v-button
				v-for="provider in ldapProviders"
				:key="provider.name"
				class="link-ldap"
				secondary
				small
				@click="openLdapLink(provider.name)"
			>
				<v-icon :name="provider.icon" left small />
				{{ t('link_identity_with', { provider: provider.label }) }}
			</v-button>
		</div>
	</div>
</template>

<style lang="scss" scoped>
.user-identities {
	max-inline-size: calc(var(--form-column-max-width) * 2 + var(--theme--form--column-gap));
	margin-block-end: var(--theme--form--row-gap);
}

.type-label {
	margin-block-end: 8px;
}

.identity {
	display: flex;
	gap: 8px;
	align-items: center;
	padding-block: 4px;

	.kind {
		font-weight: 600;
	}

	.hidden {
		color: var(--theme--foreground-subdued);
		font-style: italic;
	}

	.remove {
		margin-inline-start: auto;
	}
}

.remove-confirm,
.ldap-link,
.email-add {
	display: flex;
	flex-wrap: wrap;
	gap: 8px;
	align-items: center;
	margin-block: 8px;

	p {
		inline-size: 100%;
	}
}

.linking-providers {
	display: flex;
	flex-wrap: wrap;
	gap: 8px;
	margin-block-start: 8px;
}
</style>
