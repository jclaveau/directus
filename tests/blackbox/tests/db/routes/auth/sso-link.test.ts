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
	'fay-oauth',
	'gil-oauth',
	'eve-link-openid',
];

defineSsoFeature(
	'./tests/db/routes/auth/sso-link.feature',
	(issuerUrlByProvider) => {
		const oauthUrl = issuerUrlByProvider['mockoauth'];

		return {
			AUTH_PROVIDERS: 'email,mockoauth,mockopenid',

			AUTH_MOCKOAUTH_PROTOCOL: 'oauth2',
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
			AUTH_MOCKOPENID_REQUIRE_VERIFIED_EMAIL: 'false',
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
			const linkUsers = await request(getUrl(vendor))
				.get('/users')
				.query({
					fields: 'id',
					filter: JSON.stringify({
						identities: { value: { _in: SSO_SUBJECTS } },
					}),
				})
				.set('Authorization', AUTH);

			expect(linkUsers.statusCode).toBe(200);

			const linkUserIds = linkUsers.body.data.map((user: { id: string }) => {
				return user.id;
			});

			if (linkUserIds.length > 0) {
				const deletedUsers = await request(getUrl(vendor))
					.delete('/users')
					.send(linkUserIds)
					.set('Authorization', AUTH);

				expect(deletedUsers.statusCode).toBe(204);
			}
		},
	},
);
