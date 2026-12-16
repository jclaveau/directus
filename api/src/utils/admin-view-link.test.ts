import { useEnv } from '@directus/env';
import { afterEach, expect, test, vi } from 'vitest';
import { appendAdminViewLink, toAdminUrl } from './admin-view-link.js';

vi.mock('@directus/env', () => ({ useEnv: vi.fn() }));

afterEach(() => {
	vi.restoreAllMocks();
});

test('a staff mail links nothing without the switch', () => {
	vi.mocked(useEnv, { partial: true }).mockReturnValue({
		PUBLIC_URL: 'http://localhost:8055',
		USER_URLS_FALL_BACK_TO_ADMIN: false,
	});

	expect(toAdminUrl(['files', 'file-1'])).toBe(null);

	expect(appendAdminViewLink('Your export of articles is ready.', [
		'files',
		'file-1',
	])).toBe('Your export of articles is ready.\n');
});

test('a staff mail links its admin page under the switch', () => {
	vi.mocked(useEnv, { partial: true }).mockReturnValue({
		PUBLIC_URL: 'http://localhost:8055',
		USER_URLS_FALL_BACK_TO_ADMIN: true,
	});

	expect(toAdminUrl(['files', 'file-1']))
		.toBe('http://localhost:8055/admin/files/file-1');

	expect(appendAdminViewLink('Your export of articles is ready.', [
		'files',
		'file-1',
	])).toBe('Your export of articles is ready.\n\n'
		+ '<a href="http://localhost:8055/admin/files/file-1">'
		+ 'Click here to view.</a>\n');
});
