import { useEnv } from '@directus/env';
import { afterEach, expect, test, vi } from 'vitest';
import { toStaffMailAdminUrl } from './staff-mail-admin-url.js';

vi.mock('@directus/env', () => ({ useEnv: vi.fn() }));

afterEach(() => {
	vi.restoreAllMocks();
});

test('a staff mail links nothing without the switch', () => {
	vi.mocked(useEnv, { partial: true }).mockReturnValue({
		PUBLIC_URL: 'http://localhost:8055',
		USER_URLS_FALL_BACK_TO_ADMIN: false,
	});

	expect(toStaffMailAdminUrl(['files', 'file-1'])).toBe(null);
});

test('a staff mail links its admin page under the switch', () => {
	vi.mocked(useEnv, { partial: true }).mockReturnValue({
		PUBLIC_URL: 'http://localhost:8055',
		USER_URLS_FALL_BACK_TO_ADMIN: true,
	});

	expect(toStaffMailAdminUrl(['files', 'file-1']))
		.toBe('http://localhost:8055/admin/files/file-1');
});
