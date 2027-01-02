import { getUrl } from '@common/config';
import type { Vendor } from '@common/get-dbs-to-test';
import { USER } from '@common/variables';
import { startOwnInstance } from '@utils/start-own-instance';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { expect } from 'vitest';
import { defineSingularWriteFeature } from './singular-write-steps';

const AUTH = `Bearer ${USER.ADMIN.TOKEN}`;

const foundSettingsByVendor: Partial<Record<Vendor, object>> = {};

const templatesDirectory = await mkdtemp(join(tmpdir(), 'mail-pages-'));

await writeFile(
	join(templatesDirectory, 'user-invitation.liquid'),
	'<p>Welcome to {{ projectName }}</p><a class="button" href="{{ url }}">Join</a>\n',
);

defineSingularWriteFeature(
	'./tests/db/routes/system/singular-write-users-mail-pages.feature',
	{
		async beforeFeature(vendor) {
			const foundSettings = await request(getUrl(vendor))
				.get('/settings')
				.query({ fields: 'project_name,project_logo' })
				.set('Authorization', AUTH);

			expect(foundSettings.statusCode).toEqual(200);
			foundSettingsByVendor[vendor] = foundSettings.body.data;

			const uploadedLogo = await request(getUrl(vendor))
				.post('/files')
				.attach('file', Buffer.from('<svg/>'), 'own-logo.svg')
				.set('Authorization', AUTH);

			expect(uploadedLogo.statusCode).toEqual(200);

			const unnamedSettings = await request(getUrl(vendor))
				.patch('/settings')
				.send({ project_name: '', project_logo: uploadedLogo.body.data.id })
				.set('Authorization', AUTH);

			expect(unnamedSettings.statusCode).toEqual(200);
		},
		instanceUrlOf(vendor) {
			return startOwnInstance(vendor, {
				PUBLIC_URL: 'https://cms.example.com',
				USER_URLS_FALL_BACK_TO_ADMIN: 'true',
				USER_RESET_PASSWORD_URL: '',
				USER_VERIFY_EMAIL_URL: 'https://front.example.com/verified',
				USER_ACCEPT_INVITE_URL: '',
				USER_LOGIN_URL: '',
				USER_ACCOUNT_URL: '',
				USER_IDENTITY_VERIFY_URL_ALLOW_LIST:
					'https://app.example.com/verify',
				EMAIL_TEMPLATES_PATH: templatesDirectory,
			});
		},
		async afterFeature(vendor) {
			await rm(templatesDirectory, { recursive: true, force: true });

			const restoredSettings = await request(getUrl(vendor))
				.patch('/settings')
				.send(foundSettingsByVendor[vendor] ?? {})
				.set('Authorization', AUTH);

			expect(restoredSettings.statusCode).toEqual(200);
		},
	},
);
