import * as xmllintValidator from '@authenio/samlify-node-xmllint';
import { InvalidCredentialsError } from '@directus/errors';
import type {
	AuthProtocolClass,
	AuthProtocolContext,
	AuthProtocolInstance,
	AuthProtocolOptions,
	IdentityLookupOptions,
	User,
	UserIdentity,
} from '@directus/extensions-sdk/scalabus';
import * as samlify from 'samlify';

/** What the router reads off the provider `getAuthProvider` gives */
export interface SamlProvider extends AuthProtocolInstance {
	sp: samlify.ServiceProviderInstance;
	idp: samlify.IdentityProviderInstance;
}

const CLAIMS_URI = 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/';

export function createSamlAuthProtocol(
	context: AuthProtocolContext,
): AuthProtocolClass {
	const { auth: authKit, logger } = context;

	samlify.setSchemaValidator(xmllintValidator);

	return class SamlAuthProtocol
		extends authKit.PasswordAuthProtocol
		implements SamlProvider {
		sp: samlify.ServiceProviderInstance;
		idp: samlify.IdentityProviderInstance;
		config: Record<string, any>;

		constructor(options: AuthProtocolOptions, config: Record<string, any>) {
			super(options, config);

			this.config = config;

			const envPrefix = `AUTH_${config['provider'].toUpperCase()}`;

			this.sp = samlify.ServiceProvider(
				authKit.getConfigFromEnv(`${envPrefix}_SP`),
			);

			this.idp = samlify.IdentityProvider(
				authKit.getConfigFromEnv(`${envPrefix}_IDP`),
			);
		}

		override async getIdentity(
			payload: Record<string, any>,
			options: IdentityLookupOptions,
		): Promise<UserIdentity> { // bb-out-of-scope: #777 SAML login
			const {
				provider,
				emailKey,
				identifierKey,
				givenNameKey,
				familyNameKey,
				allowPublicRegistration,
			} = this.config;

			const claimEmail = payload[emailKey ?? `${CLAIMS_URI}emailaddress`];

			const claimIdentifier = payload[
				identifierKey || `${CLAIMS_URI}nameidentifier`
			];

			if (!claimIdentifier) {
				logger.warn(
					`[saml:${provider}] Failed to find user identifier for provider`
						+ ` "${provider}"`,
				);

				throw new InvalidCredentialsError();
			}

			const firstName = payload[givenNameKey ?? `${CLAIMS_URI}givenname`];
			const lastName = payload[familyNameKey ?? `${CLAIMS_URI}surname`];
			const lowerIdentifier = claimIdentifier.toLowerCase();

			return await authKit.resolveSsoIdentity(
				{ knex: this.knex, schema: this.schema },
				{
					logPrefix: `[saml:${provider}]`,
					provider,
					identifier: lowerIdentifier,
					email: claimEmail
						? String(claimEmail)
						: undefined,
					requireVerifiedEmail: this.config['requireVerifiedEmail'] !== false,
					userInfo: { ...payload },
					scope: null,
					updatePayload: {},
					createPayload: {
						provider,
						first_name: firstName,
						last_name: lastName,
						email: claimEmail,
						external_identifier: lowerIdentifier,
						role: this.config['defaultRoleId'],
					},
					hookMeta: {
						identifier: lowerIdentifier,
						provider: this.config['provider'],
						providerPayload: { ...payload },
					},
					allowPublicRegistration,
				},
				options,
			);
		}

		// There's no local checks to be done when the user is authenticated in
		// the IdP
		override async login(_user: User): Promise<void> {
			return;
		}
	};
}
