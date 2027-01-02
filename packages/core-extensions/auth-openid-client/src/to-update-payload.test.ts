import { describe, expect, test } from 'vitest';
import { toUpdatePayload } from './to-update-payload.js';

const userPayload = {
	provider: 'oidc',
	first_name: 'Ada',
	last_name: 'Lovelace',
	email: 'ada@example.com',
	external_identifier: 'subject-1',
	role: 'role-staff',
	auth_data: '{"refreshToken":"refresh"}',
};

describe('toUpdatePayload', () => {
	test.each([
		{
			providerConfig: {},
			updatePayload: { auth_data: '{"refreshToken":"refresh"}' },
		},
		{
			providerConfig: { roleMapping: { staff: 'role-staff' } },
			updatePayload: {
				auth_data: '{"refreshToken":"refresh"}',
				role: 'role-staff',
			},
		},
		{
			providerConfig: { syncUserInfo: true },
			updatePayload: {
				auth_data: '{"refreshToken":"refresh"}',
				first_name: 'Ada',
				last_name: 'Lovelace',
				email: 'ada@example.com',
			},
		},
	])('hands $updatePayload', ({ providerConfig, updatePayload }) => {
		expect(toUpdatePayload(userPayload, providerConfig))
			.toStrictEqual(updatePayload);
	});
});
