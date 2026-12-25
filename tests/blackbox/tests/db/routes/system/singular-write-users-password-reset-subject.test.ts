import { startOwnInstance } from '@utils/start-own-instance';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineSingularWriteFeature } from './singular-write-steps';

const templatesDirectory = await mkdtemp(join(tmpdir(), 'reset-subject-'));

await writeFile(
	join(templatesDirectory, 'password-reset.liquid'),
	'{% if email contains "nil-" %}{% assign subject = nil %}'
	+ '{% else %}{% assign subject = "Reset" %}{% endif %}'
	+ '<p>Reset your password</p>\n',
);

defineSingularWriteFeature(
	'./tests/db/routes/system/singular-write-users-password-reset-subject.feature',
	{
		instanceUrlOf(vendor) {
			return startOwnInstance(vendor, {
				EMAIL_TEMPLATES_PATH: templatesDirectory,
			});
		},
		async afterFeature() {
			await rm(templatesDirectory, { recursive: true, force: true });
		},
	},
);
