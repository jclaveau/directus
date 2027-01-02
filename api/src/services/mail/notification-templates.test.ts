import { InvalidPayloadError } from '@directus/errors';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { translateTemplateNotification } from './notification-templates.js';

const { customTemplatesPath } = vi.hoisted(() => {
	return { customTemplatesPath: { current: '' } };
});

vi.mock('@directus/env', async () => {
	const fs = await import('node:fs');
	const os = await import('node:os');
	const nodePath = await import('node:path');

	customTemplatesPath.current = fs.mkdtempSync(
		nodePath.join(os.tmpdir(), 'notification-templates-'),
	);

	return {
		useEnv: vi.fn().mockReturnValue({
			EMAIL_TEMPLATES_PATH: customTemplatesPath.current,
		}),
	};
});

vi.mock('../../logger/index.js', () => {
	return { useLogger: vi.fn().mockReturnValue({ warn: vi.fn() }) };
});

afterEach(() => {
	rmSync(customTemplatesPath.current, { recursive: true, force: true });
	mkdirSync(customTemplatesPath.current);
});

test('keeps the coded text without a custom template', async () => {
	const describeCodedNotification = vi.fn().mockReturnValue({
		subject: 'ann@example.com a quitté votre compte',
		message: 'Le vôtre garde tout le reste.',
	});

	await expect(translateTemplateNotification({
		templateName: 'notification-address-released',
		language: 'fr',
		data: { address: 'ann@example.com' },
		describeCodedNotification,
	})).resolves.toStrictEqual({
		subject: 'ann@example.com a quitté votre compte',
		message: 'Le vôtre garde tout le reste.',
	});

	expect(describeCodedNotification.mock.calls).toStrictEqual([['fr']]);
});

test('renders the custom template of an en account', async () => {
	writeFileSync(
		path.join(customTemplatesPath.current, 'notification-address-released.liquid'),
		'{% capture subject %}{{ address }} moved away{% endcapture %}\n'
		+ '{{ address }} is on another account now.\n',
	);

	await expect(translateTemplateNotification({
		templateName: 'notification-address-released',
		language: 'en',
		data: { address: 'ann@example.com' },
		describeCodedNotification: () => {
			return {
				subject: 'ann@example.com left your account',
				message: 'Yours keeps everything else.',
			};
		},
	})).resolves.toStrictEqual({
		subject: 'ann@example.com moved away',
		message: 'ann@example.com is on another account now.',
	});
});

test(
	'writes en to a fr account over a custom template with no fr/ copy (3 A)',
	async () => {
		writeFileSync(
			path.join(customTemplatesPath.current, 'notification-address-released.liquid'),
			'{{ address }} is on another account now.',
		);

		const describeCodedNotification = vi.fn().mockReturnValue({
			subject: 'ann@example.com left your account',
			message: 'Yours keeps everything else.',
		});

		await expect(translateTemplateNotification({
			templateName: 'notification-address-released',
			language: 'fr',
			data: { address: 'ann@example.com' },
			describeCodedNotification,
		})).resolves.toStrictEqual({
			subject: 'ann@example.com left your account',
			message: 'ann@example.com is on another account now.',
		});

		expect(describeCodedNotification.mock.calls).toStrictEqual([['en']]);
	},
);

test('refuses a custom template rendering no message', async () => {
	mkdirSync(path.join(customTemplatesPath.current, 'fr'));

	const templatePath = path.join(
		customTemplatesPath.current,
		'fr',
		'notification-address-released.liquid',
	);

	writeFileSync(
		templatePath,
		'{% capture subject %}{{ address }} a quitté ton compte{% endcapture %}\n',
	);

	await expect(translateTemplateNotification({
		templateName: 'notification-address-released',
		language: 'fr',
		data: { address: 'ann@example.com' },
		describeCodedNotification: () => {
			return {
				subject: 'ann@example.com a quitté votre compte',
				message: 'Le vôtre garde tout le reste.',
			};
		},
	})).rejects.toStrictEqual(new InvalidPayloadError({
		reason: `Template ${JSON.stringify(templatePath)} sets an empty message`,
	}));
});
