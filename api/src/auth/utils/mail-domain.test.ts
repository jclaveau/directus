import { InvalidPayloadError, ServiceUnavailableError } from '@directus/errors';
import { resolveMx } from 'node:dns/promises';
import { afterEach, expect, test, vi } from 'vitest';
import { refuseUnmailableDomain } from './mail-domain.js';

const mockedEnv = vi.hoisted(() => {
	return {
		current: {} as Record<string, unknown>,
	};
});

vi.mock('@directus/env', () => {
	return {
		useEnv: () => mockedEnv.current,
	};
});

vi.mock('node:dns/promises', () => ({ resolveMx: vi.fn() }));

afterEach(() => {
	mockedEnv.current = {};
	vi.resetAllMocks();
});

test('takes a domain with a mail server', async () => {
	vi.mocked(resolveMx).mockResolvedValueOnce([
		{ exchange: 'mx.example.com', priority: 10 },
	]);

	await expect(refuseUnmailableDomain('ann@example.com')).resolves.toBe(undefined);

	expect(vi.mocked(resolveMx).mock.calls).toStrictEqual([['example.com']]);
});

test('asks the ASCII form of the domain after the last @', async () => {
	vi.mocked(resolveMx).mockResolvedValueOnce([
		{ exchange: 'mx.example.com', priority: 10 },
	]);

	await refuseUnmailableDomain('"ann@home"@müller.example');

	expect(vi.mocked(resolveMx).mock.calls).toStrictEqual([
		['xn--mller-kva.example'],
	]);
});

test('asks nothing when AUTH_EMAIL_CHECK_DOMAIN is false', async () => {
	mockedEnv.current = { AUTH_EMAIL_CHECK_DOMAIN: false };

	await expect(refuseUnmailableDomain('ann@gmail.fr')).resolves.toBe(undefined);

	expect(resolveMx).not.toHaveBeenCalled();
});

test.each([
	{ title: 'no MX', mxRecords: [] },
	{ title: 'the null MX', mxRecords: [{ exchange: '', priority: 0 }] },
	{ title: 'a dot MX', mxRecords: [{ exchange: '.', priority: 0 }] },
])('refuses a domain with $title', async ({ mxRecords }) => {
	vi.mocked(resolveMx).mockResolvedValueOnce(mxRecords);

	await expect(refuseUnmailableDomain('ann@gmail.fr')).rejects.toStrictEqual(
		new InvalidPayloadError({ reason: '"gmail.fr" receives no mail' }),
	);
});

test.each(['ENOTFOUND', 'ENODATA'])(
	'refuses a domain the DNS answers %s for',
	async (errorCode) => {
		vi.mocked(resolveMx).mockRejectedValueOnce(
			Object.assign(new Error(`queryMx ${errorCode}`), { code: errorCode }),
		);

		await expect(refuseUnmailableDomain('ann@gmail.fr')).rejects.toStrictEqual(
			new InvalidPayloadError({ reason: '"gmail.fr" receives no mail' }),
		);
	},
);

test.each([
	{
		dnsError: Object.assign(new Error('queryMx ETIMEOUT'), { code: 'ETIMEOUT' }),
		reason: 'Could not check that "example.com" receives mail: "ETIMEOUT"',
	},
	{
		dnsError: new Error('no resolver'),
		reason: 'Could not check that "example.com" receives mail: "no resolver"',
	},
])('refuses to guess when the DNS fails: $reason', async (
	{ dnsError, reason },
) => {
	vi.mocked(resolveMx).mockRejectedValueOnce(dnsError);

	await expect(refuseUnmailableDomain('ann@example.com')).rejects.toStrictEqual(
		new ServiceUnavailableError({ service: 'dns', reason }),
	);
});
