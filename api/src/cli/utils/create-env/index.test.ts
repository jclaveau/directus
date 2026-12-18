import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import createEnv from './index.js';

let instanceFolder: string | undefined;

afterEach(async () => {
	if (instanceFolder !== undefined) {
		await rm(instanceFolder, { recursive: true, force: true });
		instanceFolder = undefined;
	}
});

// CORS_ORIGIN=true with credentials refuses the boot: a new instance names the
// origin its PUBLIC_URL example serves from.
test('writes the CORS of an instance that starts', async () => {
	instanceFolder = await mkdtemp(join(tmpdir(), 'create-env-'));

	await createEnv('sqlite3', { filename: 'data.db' }, instanceFolder);

	const envLines = (await readFile(join(instanceFolder, '.env'), 'utf8'))
		.split('\n');

	expect(envLines).toEqual(expect.arrayContaining([
		'CORS_ENABLED=true',
		'CORS_ORIGIN="http://localhost:8055"',
		'CORS_CREDENTIALS=true',
	]));
});

// Rule 5 A: the boot refuses an unset or empty page url, so `directus init`
// names each one for the operator to fill in.
test('lists the five user page urls empty', async () => {
	instanceFolder = await mkdtemp(join(tmpdir(), 'create-env-'));

	await createEnv('sqlite3', { filename: 'data.db' }, instanceFolder);

	const envLines = (await readFile(join(instanceFolder, '.env'), 'utf8'))
		.split('\n');

	expect(envLines).toEqual(expect.arrayContaining([
		'# Front pages mails link to: the boot refuses until each is an http(s) url',
		'USER_RESET_PASSWORD_URL=""',
		'USER_VERIFY_EMAIL_URL=""',
		'USER_ACCEPT_INVITE_URL=""',
		'USER_LOGIN_URL=""',
		'USER_ACCOUNT_URL=""',
	]));
});
