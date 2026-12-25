import { getUrl } from '@common/config';
import { USER } from '@common/variables';
import request from 'supertest';
import { expect } from 'vitest';
import {
	defineSsoFeature,
	SSO_CLIENT_ID,
	SSO_CLIENT_SECRET,
} from './sso-steps';

const AUTH = `Bearer ${USER.ADMIN.TOKEN}`;

// The subjects the feature's flows leave an account to, no other feature's
const SSO_SUBJECTS = [
	'ben-address-oauth',
	'cam-address-openid',
	'dan-address-openid',
	'ira-address-openid',
	'kim-address-openid',
	'lea-address-oauth',
	'mia-address-openid',
	'noa-address-openid',
];

defineSsoFeature(
	'./tests/db/routes/auth/sso-address.feature',
	(issuerUrlByProvider) => {
		const oauthUrl = issuerUrlByProvider['mockoauth'];

		return {
			AUTH_PROVIDERS: 'email,mockoauth,mockopenid',

			AUTH_MOCKOAUTH_PROTOCOL: 'oauth2',
			AUTH_MOCKOAUTH_LABEL: 'Mock OAuth',
			AUTH_MOCKOAUTH_EMAIL_VERIFIED_KEY: 'email_verified',
			AUTH_MOCKOAUTH_REQUIRE_VERIFIED_EMAIL: 'false',
			AUTH_MOCKOAUTH_MODE: 'json',
			AUTH_MOCKOAUTH_CLIENT_ID: SSO_CLIENT_ID,
			AUTH_MOCKOAUTH_CLIENT_SECRET: SSO_CLIENT_SECRET,
			AUTH_MOCKOAUTH_AUTHORIZE_URL: `${oauthUrl}/authorize`,
			AUTH_MOCKOAUTH_ACCESS_URL: `${oauthUrl}/token`,
			AUTH_MOCKOAUTH_PROFILE_URL: `${oauthUrl}/userinfo`,
			AUTH_MOCKOAUTH_IDENTIFIER_KEY: 'sub',
			AUTH_MOCKOAUTH_ALLOW_PUBLIC_REGISTRATION: 'true',

			AUTH_MOCKOPENID_PROTOCOL: 'openid',
			AUTH_MOCKOPENID_LABEL: 'Mock OpenID',
			AUTH_MOCKOPENID_MODE: 'json',
			AUTH_MOCKOPENID_CLIENT_ID: SSO_CLIENT_ID,
			AUTH_MOCKOPENID_CLIENT_SECRET: SSO_CLIENT_SECRET,
			AUTH_MOCKOPENID_ISSUER_URL: issuerUrlByProvider['mockopenid']!,
			AUTH_MOCKOPENID_ALLOW_PUBLIC_REGISTRATION: 'true',
		};
	},
	{
		// The users the registers created.
		async afterFeature(vendor) {
			const addressUsers = await request(getUrl(vendor))
				.get('/users')
				.query({
					fields: 'id',
					filter: JSON.stringify({
						_or: [
							{ identities: { value: { _in: SSO_SUBJECTS } } },
							// The account that lost its proven address
							{ first_name: { _eq: 'Ira of sso-address' } },
						],
					}),
				})
				.set('Authorization', AUTH);

			expect(addressUsers.statusCode).toBe(200);

			const addressUserIds = addressUsers.body.data.map((user: { id: string }) => {
				return user.id;
			});

			if (addressUserIds.length > 0) {
				const deletedUsers = await request(getUrl(vendor))
					.delete('/users')
					.send(addressUserIds)
					.set('Authorization', AUTH);

				expect(deletedUsers.statusCode).toBe(204);
			}
		},
	},
);
