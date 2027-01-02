import { startOwnInstance } from '@utils/start-own-instance';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineSingularWriteFeature } from './singular-write-steps';

const templatesDirectory = await mkdtemp(
	join(tmpdir(), 'flow-mail-subject-frame-'),
);

await writeFile(
	join(templatesDirectory, 'user-invitation.liquid'),
	'{% layout "base" %}{% block content %}'
	+ '{% capture subject %}Welcome{% endcapture %}'
	+ '<p>Welcome aboard</p>{% endblock %}\n',
);

await writeFile(
	join(templatesDirectory, 'base.liquid'),
	'{% layout "frame" %}{% block body %}'
	+ '<main>{% block content %}{% endblock %}</main>{% endblock %}\n',
);

await writeFile(
	join(templatesDirectory, 'frame.liquid'),
	'[{% block body %}{% endblock %}]{% assign subject = "Frame" %}\n',
);

defineSingularWriteFeature(
	'./tests/db/routes/system/singular-write-flows-mail-subject-frame.feature',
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
