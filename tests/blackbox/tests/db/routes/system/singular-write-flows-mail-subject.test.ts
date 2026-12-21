import { startOwnInstance } from '@utils/start-own-instance';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineSingularWriteFeature } from './singular-write-steps';

const templatesDirectory = await mkdtemp(join(tmpdir(), 'flow-mail-subject-'));

await writeFile(
	join(templatesDirectory, 'user-invitation.liquid'),
	'{% capture subject %}Welcome{% endcapture %}<p>Welcome aboard</p>\n',
);

defineSingularWriteFeature(
	'./tests/db/routes/system/singular-write-flows-mail-subject.feature',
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
