<script setup lang="ts">
import api from '@/api';
import { translateAPIError } from '@/lang';
import { useServerStore } from '@/stores/server';
import { useUserStore } from '@/stores/user';
import { readApiError } from '@/utils/api-error';
import { getRootPath } from '@/utils/get-root-path';
import { MAIL_LINK_IDENTITY_KIND } from '@/utils/mail-link-identity';
import { needsEmail } from '@/utils/needs-email';
import { needsVerifiedContact } from '@/utils/needs-verified-contact';
import { notify } from '@/utils/notify';
import { requestReauthentication } from '@/utils/reauthentication';
import { toAddressProofPage } from '@/utils/address-proof';
import { unexpectedError } from '@/utils/unexpected-error';
import { findContactEmail } from '@directus/utils';
import formatTitle from '@directus/format-title';
import type { UserEmail, UserIdentity } from '@directus/types';
import { useEventListener } from '@vueuse/core';
import { omit } from 'lodash';
import { computed, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute, useRouter } from 'vue-router';
import UserIdentityRow from './user-identity-row.vue';

type ShownEmail = Pick<
	UserEmail,
	'id' | 'address' | 'contact' | 'date_created'
>;

type ShownIdentity = Pick<
	UserIdentity,
	'id' | 'kind' | 'value' | 'date_created'
> & { email: string | null };

/** The address or the identity a typed confirmation removes */
type PendingRemoval = {
	id: string;
	path: 'emails' | 'identities';
	confirmation: string;
};

const LINKING_SSO_PROTOCOLS = ['oauth2', 'openid', 'saml'];

const { t } = useI18n();

const route = useRoute();
const router = useRouter();
const serverStore = useServerStore();
const userStore = useUserStore();

const userEmails = ref<ShownEmail[]>([]);
const userIdentities = ref<ShownIdentity[]>([]);
const removingRow = ref(false);
const verifyingEmailId = ref<string | null>(null);
const emailToVerify = ref<ShownEmail | null>(null);
const provingProviderNames = ref<string[]>([]);
const pendingRemoval = ref<PendingRemoval | null>(null);
const typedConfirmation = ref<string | null>(null);
const ldapLinkProvider = ref<string | null>(null);
const ldapIdentifier = ref<string | null>(null);
const ldapPassword = ref<string | null>(null);
const addingEmail = ref(false);
const addedEmail = ref<string | null>(null);
const savingIdentity = ref(false);

const contactAddress = computed(() => findContactEmail(userEmails.value));

// f: a mail-link identity proves an address, it is no login to list or remove
const loginIdentities = computed(() => {
	return userIdentities.value.filter(({ kind }) => {
		return kind !== MAIL_LINK_IDENTITY_KIND;
	});
});

/** Each address with the logins it came from, verified while one proves it */
const emailRows = computed(() => {
	return userEmails.value.map((userEmail) => {
		return {
			...userEmail,
			verified: userIdentities.value.some(({ email }) => {
				return email === userEmail.id;
			}),
			identities: loginIdentities.value.filter(({ email }) => {
				return email === userEmail.id;
			}),
		};
	});
});

// 168.1 A: a login whose provider sent no address
const addresslessIdentities = computed(() => {
	return loginIdentities.value.filter(({ email }) => email === null);
});

// An account keeps one way to log in
const hasRemovableIdentity = computed(() => {
	return loginIdentities.value.length > 1 || userEmails.value.length > 0;
});

const addressMissing = computed(() => needsEmail(userStore.currentUser));

// A link the provider's login or its address refused
const linkRefusal = computed(() => {
	const refusalCode = Array.isArray(route.query.reason)
		? route.query.reason[0]
		: route.query.reason;

	return refusalCode
		? translateAPIError(refusalCode)
		: null;
});

// 227 A: the address a link left the page to verify, back from the provider
const verifyingAddress = computed(() => {
	return Array.isArray(route.query.verify_address)
		? route.query.verify_address[0]
		: route.query.verify_address;
});

// 227 A: the provider proved another address than the one it was to verify
const addressStillUnverified = computed(() => {
	if (linkRefusal.value) {
		return null;
	}

	const verifyingEmail = emailRows.value.find(({ address }) => {
		return address === verifyingAddress.value;
	});

	return verifyingEmail?.verified === false
		? verifyingEmail.address
		: null;
});

const linkingProviders = computed(() => {
	// An earlier return's reason and address would show again on this one
	const returnUrl = new URL(window.location.href);
	returnUrl.searchParams.delete('reason');
	returnUrl.searchParams.delete('verify_address');

	return serverStore.auth.providers
		.filter((provider) => LINKING_SSO_PROTOCOLS.includes(provider.protocol))
		.map((provider) => {
			return {
				name: provider.name,
				label: provider.label || formatTitle(provider.name),
				icon: provider.icon ?? 'account_circle',
				link: buildLinkUrl(provider.name, returnUrl.href),
			};
		});
});

// 225 B, 227 A: the linking providers whose login may prove the address, in
// the order the API lists them; the link comes back naming the address
const provingProviders = computed(() => {
	const returnUrl = new URL(window.location.href);
	returnUrl.searchParams.set('verify_address', emailToVerify.value?.address ?? '');
	// The provider's answer, not an earlier link's refusal, tells what it proved
	returnUrl.searchParams.delete('reason');

	return provingProviderNames.value.flatMap((providerName) => {
		const linkingProvider = linkingProviders.value.find(({ name }) => {
			return name === providerName;
		});

		return linkingProvider
			? [{ ...linkingProvider, link: buildLinkUrl(providerName, returnUrl.href) }]
			: [];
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

onMounted(async () => {
	addingEmail.value = addressMissing.value;

	// 3 A: a link refused for a stale proof asks the proof, then drops the refusal
	if (route.query.reason === 'REAUTHENTICATION_REQUIRED') {
		requestReauthentication().then(async (proofGiven) => {
			if (proofGiven) {
				await router.replace({ query: omit(route.query, 'reason') });
			}
		});
	}

	await fetchIdentities();
});

// The mailed link opens in another tab: coming back shows what it verified
useEventListener(document, 'visibilitychange', async () => {
	if (document.visibilityState === 'visible') {
		await refreshAccount();
	}
});

// The router lets no other page open while the store's account has no address
// (175 A), nor while an enforced TFA waits for a verified contact (333 A)
async function refreshAccount() {
	await fetchIdentities();

	const { currentUser } = userStore;

	const tfaWaiting = currentUser !== null
		&& 'id' in currentUser
		&& currentUser.enforce_tfa
		&& needsVerifiedContact(currentUser);

	if (addressMissing.value || tfaWaiting) {
		await userStore.hydrate();
	}
}

function buildLinkUrl(providerName: string, redirectUrl: string): string {
	const linkUrl = new URL(window.location.origin);
	linkUrl.pathname = `${getRootPath()}users/me/identities/${providerName}`;
	linkUrl.searchParams.set('redirect', redirectUrl);

	return linkUrl.toString();
}

async function fetchIdentities() {
	try {
		const response = await api.get('/users/me', {
			params: {
				fields: [
					'emails.id',
					'emails.address',
					'emails.contact',
					'emails.date_created',
					'identities.id',
					'identities.kind',
					'identities.value',
					'identities.date_created',
					'identities.email',
				],
			},
		});

		userEmails.value = response.data.data.emails;
		userIdentities.value = response.data.data.identities;
	}
	catch (error) {
		unexpectedError(error);
	}
}

// Point 17.2 A: a removal logs out the sessions the identity opened, so the
// user types what it removes first
function askRemoval(removal: PendingRemoval) {
	pendingRemoval.value = removal;
	typedConfirmation.value = null;
}

function askEmailRemoval({ id, address }: ShownEmail) {
	askRemoval({ id, path: 'emails', confirmation: address });
}

function askIdentityRemoval({ id, kind }: ShownIdentity) {
	askRemoval({ id, path: 'identities', confirmation: formatTitle(kind) });
}

async function removeRow() {
	if (pendingRemoval.value === null) {
		return;
	}

	const { id, path } = pendingRemoval.value;
	removingRow.value = true;

	try {
		await api.delete(`/users/me/${path}/${id}`);
		pendingRemoval.value = null;
		await fetchIdentities();
	}
	catch (error) {
		unexpectedError(error);
	}
	finally {
		removingRow.value = false;
	}
}

async function setContactEmail(emailId: string) {
	try {
		await api.patch(`/users/me/emails/${emailId}`, { contact: true });
		await refreshAccount();
	}
	catch (error) {
		unexpectedError(error);
	}
}

// 179.1 A: adding an address only mails its link, the click writes it. An
// unverified address of the account is mailed its link again
async function mailVerification(address: string | null) {
	await api.post('/users/me/emails', { address });
	notify({ title: t('verification_mail_sent', { address }) });
}

async function openVerification(shownEmail: ShownEmail) {
	emailToVerify.value = shownEmail;
	provingProviderNames.value = [];

	try {
		const response = await api.get('/users/me/email-providers', {
			params: { address: shownEmail.address },
		});

		// A dialog closed or reopened meanwhile shows another address
		if (emailToVerify.value?.id === shownEmail.id) {
			provingProviderNames.value = response.data.data;
		}
	}
	catch (error) {
		unexpectedError(error);
	}
}

async function requestVerification({ id, address }: ShownEmail) {
	verifyingEmailId.value = id;

	try {
		await mailVerification(address);
		emailToVerify.value = null;
	}
	catch (error) {
		unexpectedError(error);
	}
	finally {
		verifyingEmailId.value = null;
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
		await refreshAccount();
	}
	catch (error) {
		const proofToken = readApiError(error)?.extensions?.proof;

		if (proofToken !== undefined) {
			await router.push(toAddressProofPage(proofToken));
			return;
		}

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

async function addEmail() {
	savingIdentity.value = true;

	try {
		await mailVerification(addedEmail.value);
		addingEmail.value = addressMissing.value;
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

		<v-notice v-if="addressMissing" class="address-missing" type="danger">
			<div>
				<strong>{{ t('email_required_title') }}</strong>
				<p>{{ t('email_required_copy') }}</p>
			</div>
		</v-notice>

		<v-notice v-if="linkRefusal" class="link-refusal" type="warning">
			{{ linkRefusal }}
		</v-notice>

		<v-notice
			v-if="addressStillUnverified"
			class="address-still-unverified"
			type="warning"
		>
			{{ t('address_still_unverified', { address: addressStillUnverified }) }}
		</v-notice>

		<div
			v-for="emailRow in emailRows"
			:key="emailRow.id"
			class="email-group"
			:data-email="emailRow.id"
		>
			<div class="email">
				<v-icon name="alternate_email" small />
				<span class="address">{{ emailRow.address }}</span>
				<v-chip v-if="emailRow.address === contactAddress" class="contact" small>
					{{ t('contact') }}
				</v-chip>
				<v-chip v-if="emailRow.verified" class="verified" small>
					{{ t('verified') }}
				</v-chip>
				<v-button
					v-else
					class="verify"
					x-small
					secondary
					@click="openVerification(emailRow)"
				>
					{{ t('verify_address') }}
				</v-button>
				<v-button
					v-if="emailRow.verified && emailRow.address !== contactAddress"
					v-tooltip="t('set_contact_address')"
					class="set-contact"
					icon
					x-small
					secondary
					@click="setContactEmail(emailRow.id)"
				>
					<v-icon name="star" small />
				</v-button>
				<v-button
					v-if="emailRow.address !== contactAddress"
					v-tooltip="t('remove')"
					class="remove"
					icon
					x-small
					secondary
					@click="askEmailRemoval(emailRow)"
				>
					<v-icon name="close" small />
				</v-button>
			</div>

			<user-identity-row
				v-for="userIdentity in emailRow.identities"
				:key="userIdentity.id"
				:identity="userIdentity"
				:removable="hasRemovableIdentity"
				@remove="askIdentityRemoval(userIdentity)"
			/>
		</div>

		<div v-if="addresslessIdentities.length > 0" class="no-address">
			<p class="group-label">{{ t('no_email_address') }}</p>
			<user-identity-row
				v-for="userIdentity in addresslessIdentities"
				:key="userIdentity.id"
				:identity="userIdentity"
				:removable="hasRemovableIdentity"
				@remove="askIdentityRemoval(userIdentity)"
			/>
		</div>

		<v-dialog
			:model-value="emailToVerify !== null"
			@update:model-value="emailToVerify = null"
			@esc="emailToVerify = null"
		>
			<v-card v-if="emailToVerify" class="verification">
				<v-card-title>
					{{ t('verify_address_title', { address: emailToVerify.address }) }}
				</v-card-title>
				<v-card-text>
					<v-button
						class="send-verification"
						secondary
						full-width
						:loading="verifyingEmailId === emailToVerify.id"
						@click="requestVerification(emailToVerify)"
					>
						<v-icon name="alternate_email" left small />
						{{ t('send_verification_mail') }}
					</v-button>
					<template v-if="provingProviders.length > 0">
						<v-divider class="verification-or">{{ t('or') }}</v-divider>
						<v-button
							v-for="provider in provingProviders"
							:key="provider.name"
							class="verify-with-provider"
							:href="provider.link"
							secondary
							full-width
						>
							<v-icon :name="provider.icon" left small />
							{{ t('verify_with', { provider: provider.label }) }}
						</v-button>
					</template>
				</v-card-text>
				<v-card-actions>
					<v-button secondary @click="emailToVerify = null">
						{{ t('cancel') }}
					</v-button>
				</v-card-actions>
			</v-card>
		</v-dialog>

		<div v-if="pendingRemoval" class="remove-confirm">
			<p>
				{{ t(
					pendingRemoval.path === 'emails'
						? 'remove_email_confirm'
						: 'remove_identity_confirm',
					{ address: pendingRemoval.confirmation },
				) }}
			</p>
			<v-input v-model="typedConfirmation" class="typed-address" autofocus />
			<v-button secondary small @click="pendingRemoval = null">
				{{ t('cancel') }}
			</v-button>
			<v-button
				class="confirm-remove"
				kind="danger"
				small
				:disabled="typedConfirmation !== pendingRemoval.confirmation"
				:loading="removingRow"
				@click="removeRow"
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

		<form v-if="addingEmail" class="email-add" @submit.prevent="addEmail">
			<v-input
				v-model="addedEmail"
				class="added-email"
				type="email"
				:placeholder="t('email')"
			/>
			<v-button v-if="!addressMissing" secondary small @click="addingEmail = false">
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

.address-missing,
.link-refusal,
.address-still-unverified,
.no-address {
	margin-block: 8px;
}

.email {
	display: flex;
	gap: 8px;
	align-items: center;
	padding-block: 4px;

	.address {
		font-weight: 600;
	}

	.remove {
		margin-inline-start: auto;
	}
}

.group-label {
	color: var(--theme--foreground-subdued);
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

.verification .v-card-text {
	display: flex;
	flex-direction: column;
	gap: 8px;
}

.linking-providers {
	display: flex;
	flex-wrap: wrap;
	gap: 8px;
	margin-block-start: 8px;
}
</style>
