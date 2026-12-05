import { test, expect, vi } from 'vitest';
import { createI18n } from 'vue-i18n';

import { userName } from '@/utils/user-name';

vi.mock('@/lang', () => {
	return {
		i18n: createI18n({
			legacy: false,
			locale: 'en-US',
			messages: {
				'en-US': {
					unknown_user: 'TEST_UNKNOWN',
				},
			},
		}),
	};
});

test(`Returns unknown when user isn't passed`, () => {
	expect(userName()).toBe('TEST_UNKNOWN');
	expect(userName(undefined)).toBe('TEST_UNKNOWN');
});

test(`Returns first + last name if both exist`, () => {
	expect(userName({ first_name: 'Test', last_name: 'Last' })).toBe('Test Last');
});

test(`Returns just first name if last name doesn't exist`, () => {
	expect(userName({ first_name: 'Test' })).toBe('Test');
});

test(`Returns the primary email if first name doesn't exist`, () => {
	expect(
		userName({
			identities: [
				{
					id: '4f1f6f0e-9a59-4c5e-8d4b-0c2a6f0d1e11',
					user: '12345',
					kind: 'email',
					value: 'test@example.com',
					verified: true,
					primary: true,
					date_created: '2026-01-01T00:00:00.000Z',
					email: 'test@example.com',
					auth_data: null,
					user_info: null,
					scope: null,
				},
			],
		}),
	).toBe('test@example.com');
});

test(`Returns the kind and value of an SSO identity holding no email`, () => {
	expect(
		userName({
			identities: [
				{
					id: '4f1f6f0e-9a59-4c5e-8d4b-0c2a6f0d1e11',
					user: '12345',
					kind: 'github',
					value: '583231',
					verified: true,
					primary: true,
					date_created: '2026-01-01T00:00:00.000Z',
					email: null,
					auth_data: null,
					user_info: null,
					scope: null,
				},
			],
		}),
	).toBe('github:583231');
});

test(`Returns unknown for another user, whose identities are not readable`, () => {
	expect(userName({ id: '12345', identities: [] })).toBe('TEST_UNKNOWN');
});

test(`Returns unknown if name and email are missing`, () => {
	expect(userName({ id: '12345' })).toBe('TEST_UNKNOWN');
});
