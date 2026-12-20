import { createTestingPinia } from '@pinia/testing';
import { mount } from '@vue/test-utils';
import { expect, test, vi } from 'vitest';
import { defineComponent } from 'vue';

vi.mock('@/api', () => ({ default: { post: vi.fn() } }));

import api from '@/api';
import { useTFASetup } from './use-tfa-setup';

test('enabling sends the password typed for the secret (313 A)', async () => {
	const { vm: tfaSetup } = mount(defineComponent({
		setup: () => useTFASetup(false),
		template: '<div />',
	}), {
		global: { plugins: [createTestingPinia({ createSpy: vi.fn })] },
	});

	tfaSetup.password = 'first-password';
	tfaSetup.secret = 'S3CR3T';
	tfaSetup.otp = '123456';

	await tfaSetup.enableTFA();

	expect(vi.mocked(api.post).mock.calls).toStrictEqual([
		[
			'/users/me/tfa/enable',
			{ otp: '123456', secret: 'S3CR3T', password: 'first-password' },
		],
	]);

	expect(tfaSetup.password).toBe('');
});
