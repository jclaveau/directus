import { startOwnInstance } from '@utils/start-own-instance';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineSingularWriteFeature } from './singular-write-steps';

const templatesDirectory = await mkdtemp(join(tmpdir(), 'flow-mail-subject-'));

await writeFile(
	join(templatesDirectory, 'user-invitation.liquid'),
	'{% layout "base" %}{% capture subject %}Welcome{% endcapture %}'
	+ '{% block content %}<p>Welcome aboard</p>{% endblock %}\n',
);

await writeFile(
	join(templatesDirectory, 'base.liquid'),
	'{% capture subject %}News{% endcapture %}'
	+ '<main>{% block content %}{% endblock %}</main>\n',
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
