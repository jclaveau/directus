import { getUrl } from '@common/config';
import { ROLE, USER } from '@common/variables';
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
	'ada-oauth',
	'ana-openid',
	'grace-openid',
	'kay-oauth',
	'lin-openid',
	'mia-session',
	'mia-oauth',
	'ned-openid',
	'oli-oauth',
];

// The roles the feature names `sso_staff` and `sso_auditors`.
const STAFF_ROLE_ID = '5b3e8f0a-9c41-4d6e-8a2f-1c7d3e9b6a04';
const AUDITORS_ROLE_ID = '0c6f2a9d-3e18-4b57-9d40-7a1e5c8b2f63';

defineSsoFeature(
	'./tests/db/routes/auth/sso-login.feature',
	(issuerUrlByProvider) => {
		const oauthUrl = issuerUrlByProvider['mockoauth'];

		return {
			AUTH_PROVIDERS: 'email,mockoauth,mockopenid,mockclosed,mocksession',

			AUTH_MOCKOAUTH_PROTOCOL: 'oauth2',
			AUTH_MOCKOAUTH_REQUIRE_VERIFIED_EMAIL: 'false',
			AUTH_MOCKOAUTH_MODE: 'json',
			AUTH_MOCKOAUTH_CLIENT_ID: SSO_CLIENT_ID,
			AUTH_MOCKOAUTH_CLIENT_SECRET: SSO_CLIENT_SECRET,
			AUTH_MOCKOAUTH_AUTHORIZE_URL: `${oauthUrl}/authorize`,
			AUTH_MOCKOAUTH_ACCESS_URL: `${oauthUrl}/token`,
			AUTH_MOCKOAUTH_PROFILE_URL: `${oauthUrl}/userinfo`,
			AUTH_MOCKOAUTH_IDENTIFIER_KEY: 'sub',
			AUTH_MOCKOAUTH_FIRST_NAME_KEY: 'given_name',
			AUTH_MOCKOAUTH_LAST_NAME_KEY: 'family_name',
			AUTH_MOCKOAUTH_ALLOW_PUBLIC_REGISTRATION: 'true',
			AUTH_MOCKOAUTH_SYNC_USER_INFO: 'true',
			AUTH_MOCKOAUTH_DEFAULT_ROLE_ID: ROLE.TESTS_FLOW.ID,
			AUTH_MOCKOAUTH_ROLE_MAPPING:
				`json:${JSON.stringify({
					staff: STAFF_ROLE_ID,
					auditors: AUDITORS_ROLE_ID,
				})}`,

			AUTH_MOCKCLOSED_PROTOCOL: 'oauth2',
			AUTH_MOCKCLOSED_REQUIRE_VERIFIED_EMAIL: 'false',
			AUTH_MOCKCLOSED_MODE: 'json',
			AUTH_MOCKCLOSED_CLIENT_ID: SSO_CLIENT_ID,
			AUTH_MOCKCLOSED_CLIENT_SECRET: SSO_CLIENT_SECRET,
			AUTH_MOCKCLOSED_AUTHORIZE_URL: `${oauthUrl}/authorize`,
			AUTH_MOCKCLOSED_ACCESS_URL: `${oauthUrl}/token`,
			AUTH_MOCKCLOSED_PROFILE_URL: `${oauthUrl}/userinfo`,
			AUTH_MOCKCLOSED_IDENTIFIER_KEY: 'sub',
			AUTH_MOCKCLOSED_EMAIL_VERIFIED_KEY: 'email_verified',
			AUTH_MOCKCLOSED_ALLOW_PUBLIC_REGISTRATION: 'false',

			AUTH_MOCKSESSION_PROTOCOL: 'oauth2',
			AUTH_MOCKSESSION_REQUIRE_VERIFIED_EMAIL: 'false',
			AUTH_MOCKSESSION_CLIENT_ID: SSO_CLIENT_ID,
			AUTH_MOCKSESSION_CLIENT_SECRET: SSO_CLIENT_SECRET,
			AUTH_MOCKSESSION_AUTHORIZE_URL: `${oauthUrl}/authorize`,
			AUTH_MOCKSESSION_ACCESS_URL: `${oauthUrl}/token`,
			AUTH_MOCKSESSION_PROFILE_URL: `${oauthUrl}/userinfo`,
			AUTH_MOCKSESSION_IDENTIFIER_KEY: 'sub',
			AUTH_MOCKSESSION_ALLOW_PUBLIC_REGISTRATION: 'true',

			AUTH_MOCKOPENID_PROTOCOL: 'openid',
			AUTH_MOCKOPENID_REQUIRE_VERIFIED_EMAIL: 'false',
			AUTH_MOCKOPENID_MODE: 'json',
			AUTH_MOCKOPENID_CLIENT_ID: SSO_CLIENT_ID,
			AUTH_MOCKOPENID_CLIENT_SECRET: SSO_CLIENT_SECRET,
			AUTH_MOCKOPENID_ISSUER_URL: issuerUrlByProvider['mockopenid']!,
			AUTH_MOCKOPENID_ALLOW_PUBLIC_REGISTRATION: 'true',
			AUTH_MOCKOPENID_SYNC_USER_INFO: 'true',
			AUTH_MOCKOPENID_DEFAULT_ROLE_ID: ROLE.TESTS_FLOW.ID,
			AUTH_MOCKOPENID_ROLE_MAPPING:
				`json:${JSON.stringify({
					staff: STAFF_ROLE_ID,
					auditors: AUDITORS_ROLE_ID,
				})}`,
		};
	},
	{
		mockNameByProvider: { mockclosed: 'mockoauth', mocksession: 'mockoauth' },
		async beforeFeature(vendor) {
			const created = await request(getUrl(vendor))
				.post('/roles')
				.send([
					{ id: STAFF_ROLE_ID, name: 'sso_staff' },
					{ id: AUDITORS_ROLE_ID, name: 'sso_auditors' },
				])
				.set('Authorization', AUTH);

			expect(created.statusCode).toBe(200);
		},
		// The users the registers created, then their role.
		async afterFeature(vendor) {
			const ssoUsers = await request(getUrl(vendor))
				.get('/users')
				.query({
					fields: 'id',
					filter: JSON.stringify({
						identities: { value: { _in: SSO_SUBJECTS } },
					}),
				})
				.set('Authorization', AUTH);

			expect(ssoUsers.statusCode).toBe(200);

			const ssoUserIds = ssoUsers.body.data.map((user: { id: string }) => {
				return user.id;
			});

			if (ssoUserIds.length > 0) {
				const deletedUsers = await request(getUrl(vendor))
					.delete('/users')
					.send(ssoUserIds)
					.set('Authorization', AUTH);

				expect(deletedUsers.statusCode).toBe(204);
			}

			const deletedRoles = await request(getUrl(vendor))
				.delete('/roles')
				.send([STAFF_ROLE_ID, AUDITORS_ROLE_ID])
				.set('Authorization', AUTH);

			expect(deletedRoles.statusCode).toBe(204);
		},
	},
);
