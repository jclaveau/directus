import { getUrl } from '@common/config';
import type { Vendor } from '@common/get-dbs-to-test';
import { USER } from '@common/variables';
import request from 'supertest';
import { expect } from 'vitest';
import { defineSpawnedWriteFeature } from '../system/spawned-write-steps';

const AUTH = `Bearer ${USER.ADMIN.TOKEN}`;

// The Argon2 hash of `first-password`
const FIRST_PASSWORD_HASH = '$argon2id$v=19$m=1024,p=1,t=1'
	+ '$BcPsdrIsNpFpkpLtDh95FA$PyzvmEPs65/hmc0s';

const SETTING_FIELDS = [
	'auth_login_attempts',
	'public_registration',
	'public_registration_verify_email',
	'public_registration_email_filter',
];

const settingsByVendor: Partial<Record<Vendor, Record<string, unknown>>> = {};

defineSpawnedWriteFeature(
	'./tests/db/routes/users/account-attempts.feature',
	{
		envOverrides: {
			ACCOUNT_ATTEMPTS_WINDOW: '1h',
		},
		knownKeys: () => {
			return { 'first-password-hash': FIRST_PASSWORD_HASH };
		},
		async beforeFeature(vendor) {
			const response = await request(getUrl(vendor))
				.get('/settings')
				.query({ fields: SETTING_FIELDS.join(',') })
				.set('Authorization', AUTH);

			expect(response.statusCode).toEqual(200);

			settingsByVendor[vendor] = response.body.data;
		},
		async afterFeature(vendor) {
			const response = await request(getUrl(vendor))
				.patch('/settings')
				.send(settingsByVendor[vendor] ?? {})
				.set('Authorization', AUTH);

			expect(response.statusCode).toEqual(200);
		},
	},
);
