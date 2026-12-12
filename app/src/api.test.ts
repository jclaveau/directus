import { afterEach, expect, test, vi } from 'vitest';
import api, { onError } from './api';
import {
	pendingProof,
	settleReauthentication,
} from './utils/reauthentication';

vi.mock('./sdk', () => ({ default: { getToken: vi.fn() } }));

afterEach(() => {
	settleReauthentication(false);
	vi.restoreAllMocks();
});

test('a write refused for a stale proof is sent again (188 A)', async () => {
	const sentAgain = vi.spyOn(api, 'request')
		.mockResolvedValue({ data: { data: 'email-two' } });

	const refusedWrite = onError({
		config: { method: 'delete', url: '/users/me/emails/email-two' },
		response: {
			data: { errors: [{ extensions: { code: 'REAUTHENTICATION_REQUIRED' } }] },
		},
	} as any);

	await vi.waitFor(() => expect(pendingProof.value).not.toBe(null));
	settleReauthentication(true);

	await expect(refusedWrite).resolves
		.toStrictEqual({ data: { data: 'email-two' } });

	expect(sentAgain.mock.calls).toStrictEqual([[{
		method: 'delete',
		url: '/users/me/emails/email-two',
		reauthenticated: true,
	}]]);
});

test('a cancelled proof keeps the write refused (188 A)', async () => {
	const sentAgain = vi.spyOn(api, 'request');

	const staleRefusal = {
		config: { method: 'delete', url: '/users/me/emails/email-two' },
		response: {
			data: { errors: [{ extensions: { code: 'REAUTHENTICATION_REQUIRED' } }] },
		},
	};

	const refusedWrite = onError(staleRefusal as any);

	await vi.waitFor(() => expect(pendingProof.value).not.toBe(null));
	settleReauthentication(false);

	await expect(refusedWrite).rejects.toBe(staleRefusal);
	expect(sentAgain).not.toHaveBeenCalled();
});

test('a write refused again after its proof asks no second proof', async () => {
	const staleRefusal = {
		config: {
			method: 'delete',
			url: '/users/me/emails/email-two',
			reauthenticated: true,
		},
		response: {
			data: { errors: [{ extensions: { code: 'REAUTHENTICATION_REQUIRED' } }] },
		},
	};

	await expect(onError(staleRefusal as any)).rejects.toBe(staleRefusal);
	expect(pendingProof.value).toBe(null);
});
