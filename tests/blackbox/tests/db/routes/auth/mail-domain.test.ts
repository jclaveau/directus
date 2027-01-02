import config, { getUrl } from '@common/config';
import type { Vendor } from '@common/get-dbs-to-test';
import { USER } from '@common/variables';
import { startDnsServer } from '@utils/start-dns-server';
import { startOwnInstance } from '@utils/start-own-instance';
import request from 'supertest';
import { expect } from 'vitest';
import { defineSingularWriteFeature } from '../system/singular-write-steps';

const AUTH = `Bearer ${USER.ADMIN.TOKEN}`;

const REGISTRATION_FIELDS = [
	'public_registration',
	'public_registration_verify_email',
	'public_registration_role',
	'public_registration_email_filter',
];

const foundSettingsByVendor: Partial<Record<Vendor, object>> = {};

const { resolverNodeOption, closeServer } = await startDnsServer({
	'mails.example.com': ['mx.mails.example.com'],
	'hosted.example.com': ['mx1.Corp.example.net'],
	'null-mx.example.com': [''],
	'no-mx.example.com': [],
	'broken.example.com': 'SERVFAIL',
});

defineSingularWriteFeature('./tests/db/routes/auth/mail-domain.feature', {
	async beforeFeature(vendor) {
		const foundSettings = await request(getUrl(vendor))
			.get('/settings')
			.query({ fields: REGISTRATION_FIELDS.join(',') })
			.set('Authorization', AUTH);

		expect(foundSettings.statusCode).toEqual(200);
		foundSettingsByVendor[vendor] = foundSettings.body.data;

		const openedSettings = await request(getUrl(vendor))
			.patch('/settings')
			.send({
				public_registration: true,
				public_registration_verify_email: true,
				public_registration_role: null,
				public_registration_email_filter: null,
			})
			.set('Authorization', AUTH);

		expect(openedSettings.statusCode).toEqual(200);
	},
	instanceUrlOf(vendor) {
		return startOwnInstance(vendor, {
			NODE_OPTIONS: [config.envs[vendor]['NODE_OPTIONS'], resolverNodeOption]
				.filter(Boolean)
				.join(' '),
			AUTH_EMAIL_REFUSE_UNMAILABLE_DOMAIN: 'true',
			EMAIL_SMTP_PORT: '1',
			AUTH_PROVIDERS: 'email,mockvouch,mockhost',

			AUTH_MOCKVOUCH_PROTOCOL: 'oauth2',
			AUTH_MOCKVOUCH_CLIENT_ID: 'mail-domain',
			AUTH_MOCKVOUCH_CLIENT_SECRET: 'mail-domain-secret',
			AUTH_MOCKVOUCH_AUTHORIZE_URL: 'http://127.0.0.1:1/authorize',
			AUTH_MOCKVOUCH_ACCESS_URL: 'http://127.0.0.1:1/token',
			AUTH_MOCKVOUCH_PROFILE_URL: 'http://127.0.0.1:1/userinfo',
			AUTH_MOCKVOUCH_EMAIL_VERIFIED_KEY: 'email_verified',

			AUTH_MOCKHOST_PROTOCOL: 'oauth2',
			AUTH_MOCKHOST_CLIENT_ID: 'mail-domain',
			AUTH_MOCKHOST_CLIENT_SECRET: 'mail-domain-secret',
			AUTH_MOCKHOST_AUTHORIZE_URL: 'http://127.0.0.1:1/authorize',
			AUTH_MOCKHOST_ACCESS_URL: 'http://127.0.0.1:1/token',
			AUTH_MOCKHOST_PROFILE_URL: 'http://127.0.0.1:1/userinfo',
			AUTH_MOCKHOST_REQUIRE_VERIFIED_EMAIL: 'false',
			AUTH_MOCKHOST_MAIL_SERVERS: 'elsewhere.example.net,Corp.example.net',
		});
	},
	async afterFeature(vendor) {
		closeServer();

		const restoredSettings = await request(getUrl(vendor))
			.patch('/settings')
			.send(foundSettingsByVendor[vendor] ?? {})
			.set('Authorization', AUTH);

		expect(restoredSettings.statusCode).toEqual(200);
	},
});
