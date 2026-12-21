import knex from 'knex';
import { MockClient } from 'knex-mock-client';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import getMailer from '../../mailer.js';
import { MailService } from './index.js';

const { customTemplatesPath } = vi.hoisted(() => {
	return { customTemplatesPath: { current: '' } };
});

vi.mock('@directus/env', async () => {
	const fs = await import('node:fs');
	const os = await import('node:os');
	const nodePath = await import('node:path');

	customTemplatesPath.current = fs.mkdtempSync(
		nodePath.join(os.tmpdir(), 'mail-templates-'),
	);

	return {
		useEnv: vi.fn().mockReturnValue({
			EMAIL_FROM: 'noreply@example.com',
			EMAIL_TEMPLATES_PATH: customTemplatesPath.current,
			PUBLIC_URL: 'http://localhost',
		}),
	};
});

vi.mock('../../database/index.js', () => {
	return { default: vi.fn().mockReturnValue({}) };
});

vi.mock('../../mailer.js', () => {
	return {
		default: vi.fn().mockReturnValue({
			verify: vi.fn(),
			sendMail: vi.fn().mockResolvedValue({ messageId: 'message-id' }),
		}),
	};
});

vi.mock('../../emitter.js', () => {
	return {
		default: {
			emitFilter: vi.fn((_event: string, mailOptions: unknown) => mailOptions),
		},
	};
});

vi.mock('../../logger/index.js', () => {
	return { useLogger: vi.fn().mockReturnValue({ warn: vi.fn() }) };
});

beforeEach(() => {
	vi.spyOn(MailService.prototype as any, 'getDefaultTemplateData')
		.mockResolvedValue({
			projectName: 'Rounds',
			projectColor: '#171717',
			projectLogo: 'http://localhost/admin/img/directus-white.png',
			projectUrl: '',
		});
});

afterEach(() => {
	vi.restoreAllMocks();
	rmSync(customTemplatesPath.current, { recursive: true, force: true });
	mkdirSync(customTemplatesPath.current);
});

test('renders the French text of a system template', async () => {
	await new MailService({
		schema: {} as any,
		knex: knex({ client: MockClient }),
		accountability: null,
	}).send({
		to: 'ada@example.com',
		subject: 'Demande de réinitialisation du mot de passe',
		template: {
			name: 'password-reset',
			language: 'fr',
			data: { url: 'http://localhost/reset', email: 'ada@example.com' },
		},
	});

	expect(vi.mocked(getMailer().sendMail)).toHaveBeenLastCalledWith(
		expect.objectContaining({
			html: expect.stringMatching(
				/<html lang="fr">[\s\S]*<h1>Réinitialisez votre mot de passe Rounds<\/h1>[\s\S]*Bien à vous,/,
			),
		}),
	);
});

test('renders the English text of a template given no language', async () => {
	await new MailService({
		schema: {} as any,
		knex: knex({ client: MockClient }),
		accountability: null,
	}).send({
		to: 'ada@example.com',
		subject: 'Password Reset Request',
		template: {
			name: 'password-reset',
			data: { url: 'http://localhost/reset', email: 'ada@example.com' },
		},
	});

	expect(vi.mocked(getMailer().sendMail)).toHaveBeenLastCalledWith(
		expect.objectContaining({
			html: expect.stringMatching(
				/<html lang="en">[\s\S]*<h1>Reset your Rounds password<\/h1>[\s\S]*All the best,/,
			),
		}),
	);
});

test('renders a custom template over the French system one', async () => {
	writeFileSync(
		path.join(customTemplatesPath.current, 'password-reset.liquid'),
		'<p>Custom reset of {{ projectName }}</p>',
	);

	await new MailService({
		schema: {} as any,
		knex: knex({ client: MockClient }),
		accountability: null,
	}).send({
		to: 'ada@example.com',
		subject: 'Demande de réinitialisation du mot de passe',
		template: {
			name: 'password-reset',
			language: 'fr',
			data: { url: 'http://localhost/reset', email: 'ada@example.com' },
		},
	});

	expect(vi.mocked(getMailer().sendMail)).toHaveBeenLastCalledWith(
		expect.objectContaining({ html: '<p>Custom reset of Rounds</p>' }),
	);
});

test('renders a custom fr/ template over the custom one in French', async () => {
	mkdirSync(path.join(customTemplatesPath.current, 'fr'));

	writeFileSync(
		path.join(customTemplatesPath.current, 'fr', 'password-reset.liquid'),
		'<p>Réinitialisation de {{ projectName }}</p>',
	);

	writeFileSync(
		path.join(customTemplatesPath.current, 'password-reset.liquid'),
		'<p>Custom reset of {{ projectName }}</p>',
	);

	await new MailService({
		schema: {} as any,
		knex: knex({ client: MockClient }),
		accountability: null,
	}).send({
		to: 'ada@example.com',
		subject: 'Demande de réinitialisation du mot de passe',
		template: {
			name: 'password-reset',
			language: 'fr',
			data: { url: 'http://localhost/reset', email: 'ada@example.com' },
		},
	});

	expect(vi.mocked(getMailer().sendMail)).toHaveBeenLastCalledWith(
		expect.objectContaining({
			html: '<p>Réinitialisation de Rounds</p>',
		}),
	);
});

test('renders the custom template over the custom fr/ one in English', async () => {
	mkdirSync(path.join(customTemplatesPath.current, 'fr'));

	writeFileSync(
		path.join(customTemplatesPath.current, 'fr', 'password-reset.liquid'),
		'<p>Réinitialisation de {{ projectName }}</p>',
	);

	writeFileSync(
		path.join(customTemplatesPath.current, 'password-reset.liquid'),
		'<p>Custom reset of {{ projectName }}</p>',
	);

	await new MailService({
		schema: {} as any,
		knex: knex({ client: MockClient }),
		accountability: null,
	}).send({
		to: 'ada@example.com',
		subject: 'Password Reset Request',
		template: {
			name: 'password-reset',
			language: 'en',
			data: { url: 'http://localhost/reset', email: 'ada@example.com' },
		},
	});

	expect(vi.mocked(getMailer().sendMail)).toHaveBeenLastCalledWith(
		expect.objectContaining({ html: '<p>Custom reset of Rounds</p>' }),
	);
});

test('lays out a French mail in the custom fr/ base', async () => {
	mkdirSync(path.join(customTemplatesPath.current, 'fr'));

	writeFileSync(
		path.join(customTemplatesPath.current, 'fr', 'base.liquid'),
		'<main lang="fr">{% block content %}{% endblock %}</main>',
	);

	writeFileSync(
		path.join(customTemplatesPath.current, 'base.liquid'),
		'<main>{% block content %}{% endblock %}</main>',
	);

	writeFileSync(
		path.join(customTemplatesPath.current, 'fr', 'password-reset.liquid'),
		'{% layout "base" %}{% block content %}<p>Bonjour</p>{% endblock %}',
	);

	await new MailService({
		schema: {} as any,
		knex: knex({ client: MockClient }),
		accountability: null,
	}).send({
		to: 'ada@example.com',
		subject: 'Demande de réinitialisation du mot de passe',
		template: {
			name: 'password-reset',
			language: 'fr',
			data: { url: 'http://localhost/reset', email: 'ada@example.com' },
		},
	});

	expect(vi.mocked(getMailer().sendMail)).toHaveBeenLastCalledWith(
		expect.objectContaining({
			html: '<main lang="fr"><p>Bonjour</p></main>',
		}),
	);
});

test('sends the subject a custom fr/ template sets (57 A)', async () => {
	mkdirSync(path.join(customTemplatesPath.current, 'fr'));

	writeFileSync(
		path.join(customTemplatesPath.current, 'fr', 'base.liquid'),
		'<main>{% block content %}{% endblock %}</main>',
	);

	writeFileSync(
		path.join(customTemplatesPath.current, 'fr', 'password-reset.liquid'),
		'{% capture subject %}Nouveau mot de passe{% endcapture %}'
			+ '{% layout "base" %}{% block content %}<p>Bonjour</p>{% endblock %}',
	);

	await new MailService({
		schema: {} as any,
		knex: knex({ client: MockClient }),
		accountability: null,
	}).send({
		to: 'ada@example.com',
		template: {
			name: 'password-reset',
			language: 'fr',
			data: { url: 'http://localhost/reset', email: 'ada@example.com' },
			codedSubject: 'Demande de réinitialisation du mot de passe',
		},
	});

	expect(vi.mocked(getMailer().sendMail)).toHaveBeenLastCalledWith({
		to: 'ada@example.com',
		subject: 'Nouveau mot de passe',
		from: { name: 'Rounds', address: 'noreply@example.com' },
		html: '<main><p>Bonjour</p></main>',
	});
});

test('keeps the coded subject of a custom template setting none', async () => {
	mkdirSync(path.join(customTemplatesPath.current, 'fr'));

	writeFileSync(
		path.join(customTemplatesPath.current, 'fr', 'password-reset.liquid'),
		'<p>Bonjour</p>',
	);

	await new MailService({
		schema: {} as any,
		knex: knex({ client: MockClient }),
		accountability: null,
	}).send({
		to: 'ada@example.com',
		template: {
			name: 'password-reset',
			language: 'fr',
			data: { url: 'http://localhost/reset', email: 'ada@example.com' },
			codedSubject: 'Demande de réinitialisation du mot de passe',
		},
	});

	expect(vi.mocked(getMailer().sendMail)).toHaveBeenLastCalledWith({
		to: 'ada@example.com',
		subject: 'Demande de réinitialisation du mot de passe',
		from: { name: 'Rounds', address: 'noreply@example.com' },
		html: '<p>Bonjour</p>',
	});
});

test('renders the variables of the subject a custom template sets', async () => {
	writeFileSync(
		path.join(customTemplatesPath.current, 'password-reset.liquid'),
		'{% capture subject %}\n  Reset your\n  {{ projectName }} password\n'
			+ '{% endcapture %}<p>Hello</p>',
	);

	await new MailService({
		schema: {} as any,
		knex: knex({ client: MockClient }),
		accountability: null,
	}).send({
		to: 'ada@example.com',
		template: {
			name: 'password-reset',
			language: 'en',
			data: { url: 'http://localhost/reset', email: 'ada@example.com' },
			codedSubject: 'Password Reset Request',
		},
	});

	expect(vi.mocked(getMailer().sendMail)).toHaveBeenLastCalledWith({
		to: 'ada@example.com',
		subject: 'Reset your Rounds password',
		from: { name: 'Rounds', address: 'noreply@example.com' },
		html: '<p>Hello</p>',
	});
});

test('refuses a custom template setting an empty subject', async () => {
	writeFileSync(
		path.join(customTemplatesPath.current, 'password-reset.liquid'),
		'{% capture subject %} {% endcapture %}<p>Hello</p>',
	);

	await expect(new MailService({
		schema: {} as any,
		knex: knex({ client: MockClient }),
		accountability: null,
	}).send({
		to: 'ada@example.com',
		template: {
			name: 'password-reset',
			language: 'en',
			data: { url: 'http://localhost/reset', email: 'ada@example.com' },
			codedSubject: 'Password Reset Request',
		},
	})).rejects.toMatchObject({
		message: `Invalid payload. Template ${JSON.stringify(
			path.join(customTemplatesPath.current, 'password-reset.liquid'),
		)} sets an empty subject.`,
	});
});

test('refuses a custom template setting a nil subject (436 A)', async () => {
	writeFileSync(
		path.join(customTemplatesPath.current, 'password-reset.liquid'),
		'{% assign subject = nil %}<p>Hello</p>',
	);

	await expect(new MailService({
		schema: {} as any,
		knex: knex({ client: MockClient }),
		accountability: null,
	}).send({
		to: 'ada@example.com',
		template: {
			name: 'password-reset',
			language: 'en',
			data: { url: 'http://localhost/reset', email: 'ada@example.com' },
			codedSubject: 'Password Reset Request',
		},
	})).rejects.toMatchObject({
		message: `Invalid payload. Template ${JSON.stringify(
			path.join(customTemplatesPath.current, 'password-reset.liquid'),
		)} sets a subject that is not text.`,
	});
});

test('refuses a custom template setting an object subject (436 A)', async () => {
	writeFileSync(
		path.join(customTemplatesPath.current, 'password-reset.liquid'),
		'{% assign subject = team %}<p>Hello</p>',
	);

	await expect(new MailService({
		schema: {} as any,
		knex: knex({ client: MockClient }),
		accountability: null,
	}).send({
		to: 'ada@example.com',
		template: {
			name: 'password-reset',
			language: 'en',
			data: {
				url: 'http://localhost/reset',
				email: 'ada@example.com',
				team: { name: 'Ops' },
			},
			codedSubject: 'Password Reset Request',
		},
	})).rejects.toMatchObject({
		message: `Invalid payload. Template ${JSON.stringify(
			path.join(customTemplatesPath.current, 'password-reset.liquid'),
		)} sets a subject that is not text.`,
	});
});

test('refuses an undefined custom template subject (436 A)', async () => {
	writeFileSync(
		path.join(customTemplatesPath.current, 'password-reset.liquid'),
		'{% assign subject = missing_subject %}<p>Hello</p>',
	);

	await expect(new MailService({
		schema: {} as any,
		knex: knex({ client: MockClient }),
		accountability: null,
	}).send({
		to: 'ada@example.com',
		template: {
			name: 'password-reset',
			language: 'en',
			data: { url: 'http://localhost/reset', email: 'ada@example.com' },
			codedSubject: 'Password Reset Request',
		},
	})).rejects.toMatchObject({
		message: `Invalid payload. Template ${JSON.stringify(
			path.join(customTemplatesPath.current, 'password-reset.liquid'),
		)} sets a subject that is not text.`,
	});
});

test('sends the subject a custom template assigns (436 A)', async () => {
	writeFileSync(
		path.join(customTemplatesPath.current, 'password-reset.liquid'),
		'{% assign subject = "Reset" %}<p>Hello</p>',
	);

	await new MailService({
		schema: {} as any,
		knex: knex({ client: MockClient }),
		accountability: null,
	}).send({
		to: 'ada@example.com',
		template: {
			name: 'password-reset',
			language: 'en',
			data: { url: 'http://localhost/reset', email: 'ada@example.com' },
			codedSubject: 'Password Reset Request',
		},
	});

	expect(vi.mocked(getMailer().sendMail)).toHaveBeenLastCalledWith({
		to: 'ada@example.com',
		subject: 'Reset',
		from: { name: 'Rounds', address: 'noreply@example.com' },
		html: '<p>Hello</p>',
	});
});

test('keeps the coded subject of a system template in a custom base', async () => {
	writeFileSync(
		path.join(customTemplatesPath.current, 'base.liquid'),
		'{% capture subject %}Base subject{% endcapture %}'
			+ '<main>{% block content %}{% endblock %}</main>',
	);

	await new MailService({
		schema: {} as any,
		knex: knex({ client: MockClient }),
		accountability: null,
	}).send({
		to: 'ada@example.com',
		template: {
			name: 'password-reset',
			language: 'en',
			data: { url: 'http://localhost/reset', email: 'ada@example.com' },
			codedSubject: 'Password Reset Request',
		},
	});

	expect(vi.mocked(getMailer().sendMail)).toHaveBeenLastCalledWith(
		expect.objectContaining({ subject: 'Password Reset Request' }),
	);
});

test('keeps the coded subject of a mail sent in a custom base (435 A)', async () => {
	writeFileSync(
		path.join(customTemplatesPath.current, 'base.liquid'),
		'{% capture subject %}News{% endcapture %}<main>Hi</main>',
	);

	await new MailService({
		schema: {} as any,
		knex: knex({ client: MockClient }),
		accountability: null,
	}).send({
		to: 'ada@example.com',
		template: {
			name: 'base',
			language: 'en',
			data: {},
			codedSubject: 'Hello',
		},
	});

	expect(vi.mocked(getMailer().sendMail)).toHaveBeenLastCalledWith({
		to: 'ada@example.com',
		subject: 'Hello',
		from: { name: 'Rounds', address: 'noreply@example.com' },
		html: '<main>Hi</main>',
	});
});

test('keeps the subject of a template in a custom base (443 A)', async () => {
	writeFileSync(
		path.join(customTemplatesPath.current, 'base.liquid'),
		'{% capture subject %}News{% endcapture %}'
			+ '<main>{% block content %}{% endblock %}</main>',
	);

	writeFileSync(
		path.join(customTemplatesPath.current, 'user-invitation.liquid'),
		'{% layout "base" %}{% capture subject %}Welcome{% endcapture %}'
			+ '{% block content %}<p>Hi</p>{% endblock %}',
	);

	await new MailService({
		schema: {} as any,
		knex: knex({ client: MockClient }),
		accountability: null,
	}).send({
		to: 'ada@example.com',
		template: {
			name: 'user-invitation',
			language: 'en',
			data: {},
			codedSubject: 'Coded',
		},
	});

	expect(vi.mocked(getMailer().sendMail)).toHaveBeenLastCalledWith({
		to: 'ada@example.com',
		subject: 'Welcome',
		from: { name: 'Rounds', address: 'noreply@example.com' },
		html: '<main><p>Hi</p></main>',
	});
});

test('a custom base sets no subject in its layout (443 A)', async () => {
	writeFileSync(
		path.join(customTemplatesPath.current, 'base.liquid'),
		'{% capture subject %}News{% endcapture %}'
			+ '<main>{% block content %}{% endblock %}</main>',
	);

	writeFileSync(
		path.join(customTemplatesPath.current, 'user-invitation.liquid'),
		'{% layout "base" %}{% block content %}<p>Hi</p>{% endblock %}',
	);

	await new MailService({
		schema: {} as any,
		knex: knex({ client: MockClient }),
		accountability: null,
	}).send({
		to: 'ada@example.com',
		template: {
			name: 'user-invitation',
			language: 'en',
			data: {},
			codedSubject: 'Coded',
		},
	});

	expect(vi.mocked(getMailer().sendMail)).toHaveBeenLastCalledWith({
		to: 'ada@example.com',
		subject: 'Coded',
		from: { name: 'Rounds', address: 'noreply@example.com' },
		html: '<main><p>Hi</p></main>',
	});
});

test('keeps a subject captured in a block (443 A)', async () => {
	writeFileSync(
		path.join(customTemplatesPath.current, 'base.liquid'),
		'{% capture subject %}News{% endcapture %}'
			+ '<main>{% block content %}{% endblock %}</main>',
	);

	writeFileSync(
		path.join(customTemplatesPath.current, 'user-invitation.liquid'),
		'{% layout "base" %}{% block content %}'
			+ '{% capture subject %}Welcome{% endcapture %}<p>Hi</p>{% endblock %}',
	);

	await new MailService({
		schema: {} as any,
		knex: knex({ client: MockClient }),
		accountability: null,
	}).send({
		to: 'ada@example.com',
		template: {
			name: 'user-invitation',
			language: 'en',
			data: {},
			codedSubject: 'Coded',
		},
	});

	expect(vi.mocked(getMailer().sendMail)).toHaveBeenLastCalledWith({
		to: 'ada@example.com',
		subject: 'Welcome',
		from: { name: 'Rounds', address: 'noreply@example.com' },
		html: '<main><p>Hi</p></main>',
	});
});

test('a custom base includes no subject (443 A: include)', async () => {
	writeFileSync(
		path.join(customTemplatesPath.current, 'subject-part.liquid'),
		'{% capture subject %}News{% endcapture %}',
	);

	writeFileSync(
		path.join(customTemplatesPath.current, 'base.liquid'),
		'{% include "subject-part" %}'
			+ '<main>{% block content %}{% endblock %}</main>',
	);

	writeFileSync(
		path.join(customTemplatesPath.current, 'user-invitation.liquid'),
		'{% layout "base" %}{% capture subject %}Welcome{% endcapture %}'
			+ '{% block content %}<p>Hi</p>{% endblock %}',
	);

	await new MailService({
		schema: {} as any,
		knex: knex({ client: MockClient }),
		accountability: null,
	}).send({
		to: 'ada@example.com',
		template: {
			name: 'user-invitation',
			language: 'en',
			data: {},
			codedSubject: 'Coded',
		},
	});

	expect(vi.mocked(getMailer().sendMail)).toHaveBeenLastCalledWith({
		to: 'ada@example.com',
		subject: 'Welcome',
		from: { name: 'Rounds', address: 'noreply@example.com' },
		html: '<main><p>Hi</p></main>',
	});
});

test('keeps a block subject a custom base capture holds (443 A)', async () => {
	writeFileSync(
		path.join(customTemplatesPath.current, 'base.liquid'),
		'{% capture body %}{% block content %}{% endblock %}{% endcapture %}'
			+ '<main>{{ body }}</main>',
	);

	writeFileSync(
		path.join(customTemplatesPath.current, 'user-invitation.liquid'),
		'{% layout "base" %}{% block content %}'
			+ '{% capture subject %}Welcome{% endcapture %}<p>Hi</p>{% endblock %}',
	);

	await new MailService({
		schema: {} as any,
		knex: knex({ client: MockClient }),
		accountability: null,
	}).send({
		to: 'ada@example.com',
		template: {
			name: 'user-invitation',
			language: 'en',
			data: {},
			codedSubject: 'Coded',
		},
	});

	expect(vi.mocked(getMailer().sendMail)).toHaveBeenLastCalledWith({
		to: 'ada@example.com',
		subject: 'Welcome',
		from: { name: 'Rounds', address: 'noreply@example.com' },
		html: '<main><p>Hi</p></main>',
	});
});

test('a custom base assigns no subject (443 A)', async () => {
	writeFileSync(
		path.join(customTemplatesPath.current, 'base.liquid'),
		'{% assign subject = "News" %}'
			+ '<main>{% block content %}{% endblock %}</main>',
	);

	writeFileSync(
		path.join(customTemplatesPath.current, 'user-invitation.liquid'),
		'{% layout "base" %}{% block content %}<p>Hi</p>{% endblock %}',
	);

	await new MailService({
		schema: {} as any,
		knex: knex({ client: MockClient }),
		accountability: null,
	}).send({
		to: 'ada@example.com',
		template: {
			name: 'user-invitation',
			language: 'en',
			data: {},
			codedSubject: 'Coded',
		},
	});

	expect(vi.mocked(getMailer().sendMail)).toHaveBeenLastCalledWith({
		to: 'ada@example.com',
		subject: 'Coded',
		from: { name: 'Rounds', address: 'noreply@example.com' },
		html: '<main><p>Hi</p></main>',
	});
});

test('a custom fr/base sets no subject in its layout (443 A)', async () => {
	mkdirSync(path.join(customTemplatesPath.current, 'fr'));

	writeFileSync(
		path.join(customTemplatesPath.current, 'fr', 'base.liquid'),
		'{% capture subject %}Nouvelles{% endcapture %}'
			+ '<main>{% block content %}{% endblock %}</main>',
	);

	writeFileSync(
		path.join(customTemplatesPath.current, 'fr', 'password-reset.liquid'),
		'{% layout "base" %}{% block content %}<p>Bonjour</p>{% endblock %}',
	);

	await new MailService({
		schema: {} as any,
		knex: knex({ client: MockClient }),
		accountability: null,
	}).send({
		to: 'ada@example.com',
		template: {
			name: 'password-reset',
			language: 'fr',
			data: { url: 'http://localhost/reset', email: 'ada@example.com' },
			codedSubject: 'Demande de réinitialisation du mot de passe',
		},
	});

	expect(vi.mocked(getMailer().sendMail)).toHaveBeenLastCalledWith({
		to: 'ada@example.com',
		subject: 'Demande de réinitialisation du mot de passe',
		from: { name: 'Rounds', address: 'noreply@example.com' },
		html: '<main><p>Bonjour</p></main>',
	});
});

test('a custom base layout frame sets no subject (445 A)', async () => {
	writeFileSync(
		path.join(customTemplatesPath.current, 'frame.liquid'),
		'[{% block body %}{% endblock %}]{% assign subject = "Frame" %}',
	);

	writeFileSync(
		path.join(customTemplatesPath.current, 'base.liquid'),
		'{% layout "frame" %}{% block body %}'
			+ '<main>{% block content %}{% endblock %}</main>{% endblock %}',
	);

	writeFileSync(
		path.join(customTemplatesPath.current, 'user-invitation.liquid'),
		'{% layout "base" %}{% block content %}<p>Hi</p>{% endblock %}',
	);

	await new MailService({
		schema: {} as any,
		knex: knex({ client: MockClient }),
		accountability: null,
	}).send({
		to: 'ada@example.com',
		template: {
			name: 'user-invitation',
			language: 'en',
			data: {},
			codedSubject: 'Coded',
		},
	});

	expect(vi.mocked(getMailer().sendMail)).toHaveBeenLastCalledWith({
		to: 'ada@example.com',
		subject: 'Coded',
		from: { name: 'Rounds', address: 'noreply@example.com' },
		html: '[<main><p>Hi</p></main>]',
	});
});

test('keeps a block subject in a custom base layout frame (445 A)', async () => {
	writeFileSync(
		path.join(customTemplatesPath.current, 'frame.liquid'),
		'[{% block body %}{% endblock %}]{% assign subject = "Frame" %}',
	);

	writeFileSync(
		path.join(customTemplatesPath.current, 'base.liquid'),
		'{% layout "frame" %}{% block body %}'
			+ '<main>{% block content %}{% endblock %}</main>'
			+ '{% assign shade = "dark" %}{% endblock %}',
	);

	writeFileSync(
		path.join(customTemplatesPath.current, 'user-invitation.liquid'),
		'{% layout "base" %}{% block content %}'
			+ '{% capture subject %}Welcome{% endcapture %}<p>Hi</p>{% endblock %}',
	);

	await new MailService({
		schema: {} as any,
		knex: knex({ client: MockClient }),
		accountability: null,
	}).send({
		to: 'ada@example.com',
		template: {
			name: 'user-invitation',
			language: 'en',
			data: {},
			codedSubject: 'Coded',
		},
	});

	expect(vi.mocked(getMailer().sendMail)).toHaveBeenLastCalledWith({
		to: 'ada@example.com',
		subject: 'Welcome',
		from: { name: 'Rounds', address: 'noreply@example.com' },
		html: '[<main><p>Hi</p></main>]',
	});
});

test('a frame block a block super renders sets no subject (445 A)', async () => {
	writeFileSync(
		path.join(customTemplatesPath.current, 'frame.liquid'),
		'{% block footer %}{% assign subject = "Frame" %}{% endblock %}'
			+ '[{% block body %}{% endblock %}]',
	);

	writeFileSync(
		path.join(customTemplatesPath.current, 'base.liquid'),
		'{% layout "frame" %}{% block body %}'
			+ '<main>{% block content %}{% endblock %}</main>{% endblock %}',
	);

	writeFileSync(
		path.join(customTemplatesPath.current, 'user-invitation.liquid'),
		'{% layout "base" %}{% block content %}<p>Hi</p>{% endblock %}'
			+ '{% block footer %}{{ block.super }}{% endblock %}',
	);

	await new MailService({
		schema: {} as any,
		knex: knex({ client: MockClient }),
		accountability: null,
	}).send({
		to: 'ada@example.com',
		template: {
			name: 'user-invitation',
			language: 'en',
			data: {},
			codedSubject: 'Coded',
		},
	});

	expect(vi.mocked(getMailer().sendMail)).toHaveBeenLastCalledWith({
		to: 'ada@example.com',
		subject: 'Coded',
		from: { name: 'Rounds', address: 'noreply@example.com' },
		html: '[<main><p>Hi</p></main>]',
	});
});

test('keeps a block subject equal to the frame one (445 A)', async () => {
	writeFileSync(
		path.join(customTemplatesPath.current, 'frame.liquid'),
		'{% assign subject = "Welcome" %}[{% block body %}{% endblock %}]',
	);

	writeFileSync(
		path.join(customTemplatesPath.current, 'base.liquid'),
		'{% layout "frame" %}{% block body %}'
			+ '<main>{% block content %}{% endblock %}</main>{% endblock %}',
	);

	writeFileSync(
		path.join(customTemplatesPath.current, 'user-invitation.liquid'),
		'{% layout "base" %}{% block content %}'
			+ '{% assign subject = "Welcome" %}<p>Hi</p>{% endblock %}',
	);

	await new MailService({
		schema: {} as any,
		knex: knex({ client: MockClient }),
		accountability: null,
	}).send({
		to: 'ada@example.com',
		template: {
			name: 'user-invitation',
			language: 'en',
			data: {},
			codedSubject: 'Coded',
		},
	});

	expect(vi.mocked(getMailer().sendMail)).toHaveBeenLastCalledWith({
		to: 'ada@example.com',
		subject: 'Welcome',
		from: { name: 'Rounds', address: 'noreply@example.com' },
		html: '[<main><p>Hi</p></main>]',
	});
});

test('a given subject wins over a custom template one (434 B)', async () => {
	writeFileSync(
		path.join(customTemplatesPath.current, 'user-invitation.liquid'),
		'{% capture subject %}Welcome{% endcapture %}<p>Hi</p>',
	);

	await new MailService({
		schema: {} as any,
		knex: knex({ client: MockClient }),
		accountability: null,
	}).send({
		to: 'ada@example.com',
		subject: 'Join ACME',
		template: {
			name: 'user-invitation',
			data: {},
			codedSubject: 'You\'ve been invited',
		},
	});

	expect(vi.mocked(getMailer().sendMail)).toHaveBeenLastCalledWith({
		to: 'ada@example.com',
		subject: 'Join ACME',
		from: { name: 'Rounds', address: 'noreply@example.com' },
		html: '<p>Hi</p>',
	});
});

test('a blank given subject falls through to the template one (434 B)', async () => {
	writeFileSync(
		path.join(customTemplatesPath.current, 'user-invitation.liquid'),
		'{% capture subject %}Welcome{% endcapture %}<p>Hi</p>',
	);

	await new MailService({
		schema: {} as any,
		knex: knex({ client: MockClient }),
		accountability: null,
	}).send({
		to: 'ada@example.com',
		subject: '',
		template: {
			name: 'user-invitation',
			data: {},
			codedSubject: 'You\'ve been invited',
		},
	});

	expect(vi.mocked(getMailer().sendMail)).toHaveBeenLastCalledWith({
		to: 'ada@example.com',
		subject: 'Welcome',
		from: { name: 'Rounds', address: 'noreply@example.com' },
		html: '<p>Hi</p>',
	});
});

test('sends the coded subject when nobody else sets one (434 B)', async () => {
	writeFileSync(
		path.join(customTemplatesPath.current, 'user-invitation.liquid'),
		'<p>Hi</p>',
	);

	await new MailService({
		schema: {} as any,
		knex: knex({ client: MockClient }),
		accountability: null,
	}).send({
		to: 'ada@example.com',
		template: {
			name: 'user-invitation',
			data: {},
			codedSubject: 'You\'ve been invited',
		},
	});

	expect(vi.mocked(getMailer().sendMail)).toHaveBeenLastCalledWith({
		to: 'ada@example.com',
		subject: 'You\'ve been invited',
		from: { name: 'Rounds', address: 'noreply@example.com' },
		html: '<p>Hi</p>',
	});
});

test('lays out a French system template in a custom base', async () => {
	writeFileSync(
		path.join(customTemplatesPath.current, 'base.liquid'),
		'<main>{% block content %}{% endblock %}</main>',
	);

	await new MailService({
		schema: {} as any,
		knex: knex({ client: MockClient }),
		accountability: null,
	}).send({
		to: 'ada@example.com',
		subject: 'Vous avez déjà un compte',
		template: {
			name: 'user-registration-held',
			language: 'fr',
			data: { url: 'http://localhost/admin/login', providers: 'Google' },
		},
	});

	expect(vi.mocked(getMailer().sendMail)).toHaveBeenLastCalledWith(
		expect.objectContaining({
			html: expect.stringMatching(
				/^<main>[\s\S]*<h1>Vous avez déjà un compte<\/h1>[\s\S]*<\/main>$/,
			),
		}),
	);
});

test.each([
	'address-verification',
	'identity-linked',
	'password-reset-login',
	'password-reset-new-account',
	'password-reset-unverified',
	'password-reset',
	'user-invitation',
	'user-registration-held',
	'user-registration',
])('ships a French %s laid out in the French base', async (templateName) => {
	await new MailService({
		schema: {} as any,
		knex: knex({ client: MockClient }),
		accountability: null,
	}).send({
		to: 'ada@example.com',
		subject: 'Rounds',
		template: { name: templateName, language: 'fr', data: {} },
	});

	expect(vi.mocked(getMailer().sendMail)).toHaveBeenLastCalledWith(
		expect.objectContaining({
			html: expect.stringMatching(/<html lang="fr">[\s\S]*Bien à vous,/),
		}),
	);
});

test.each([
	{
		language: 'en' as const,
		providers: 'Google or a password',
		sentence: 'You already have an account here. Log in with Google or a password.',
		buttonLabel: 'Log In',
	},
	{
		language: 'en' as const,
		providers: '',
		sentence: 'You already have an account here.',
		buttonLabel: 'Reset Your Password',
	},
	{
		language: 'fr' as const,
		providers: 'Google ou un mot de passe',
		sentence: 'Vous avez déjà un compte ici.'
			+ ' Connectez-vous avec Google ou un mot de passe.',
		buttonLabel: 'Se connecter',
	},
	{
		language: 'fr' as const,
		providers: '',
		sentence: 'Vous avez déjà un compte ici.',
		buttonLabel: 'Réinitialiser votre mot de passe',
	},
])('the $language account mail of logins "$providers" (320 A)', async (
	{ language, providers, sentence, buttonLabel },
) => {
	await new MailService({
		schema: {} as any,
		knex: knex({ client: MockClient }),
		accountability: null,
	}).send({
		to: 'ada@example.com',
		subject: 'Rounds',
		template: {
			name: 'user-registration-held',
			language,
			data: { url: 'http://localhost/login', providers },
		},
	});

	const { html } = vi.mocked(getMailer().sendMail).mock.lastCall![0];
	const mailText = String(html).replace(/\s+/g, ' ');

	expect(mailText).toContain(`${sentence} </p>`);
	expect(mailText).toContain(`>${buttonLabel}</span>`);
});

test.each([
	{
		language: 'en' as const,
		openingText: 'An account of <i>Rounds</i> asks to add this address. If it is'
			+ ' yours, click the following link to confirm it.',
		closingText: 'If this was not you, you can ignore this mail.',
	},
	{
		language: 'fr' as const,
		openingText: 'Un compte <i>Rounds</i> demande à ajouter cette adresse. Si elle'
			+ ' vous appartient, cliquez sur le lien suivant pour la confirmer.',
		closingText: 'Si vous n\'êtes pas à l\'origine de cette demande, vous pouvez'
			+ ' ignorer cet e-mail.',
	},
])('the $language verification mail asks to add the address (321 A)', async (
	{ language, openingText, closingText },
) => {
	await new MailService({
		schema: {} as any,
		knex: knex({ client: MockClient }),
		accountability: null,
	}).send({
		to: 'ada@example.com',
		subject: 'Rounds',
		template: {
			name: 'address-verification',
			language,
			data: { url: 'http://localhost/verify-email' },
		},
	});

	const { html } = vi.mocked(getMailer().sendMail).mock.lastCall![0];
	const mailText = String(html).replace(/\s+/g, ' ');

	expect(mailText).toContain(`> ${openingText} </p>`);
	expect(mailText).toContain(`> ${closingText} </p>`);
});
