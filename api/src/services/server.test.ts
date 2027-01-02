import { Readable } from 'node:stream';
import { oneLine } from '@directus/utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockEnv, holding } = vi.hoisted(() => {
	return {
		mockEnv: {} as Record<string, any>,
		holding: { value: [] as string[] | undefined },
	};
});

vi.mock('@directus/env', () => {
	return { useEnv: () => mockEnv };
});

vi.mock('directus/version', () => {
	return { version: '11.10.1' };
});

vi.mock('../logger/index.js', () => {
	return {
		useLogger: () => {
			return { warn: vi.fn(), error: vi.fn(), info: vi.fn() };
		},
	};
});

vi.mock('../cache.js', () => {
	return {
		getCache: () => {
			return { cache: null };
		},
	};
});

vi.mock('../database/index.js', () => {
	return {
		default: () => {
			return { client: { pool: { numFree: () => 1, numUsed: () => 0 } } };
		},
		hasDatabaseConnection: async () => true,
	};
});

vi.mock('../mailer.js', () => {
	return {
		default: () => {
			return { verify: vi.fn() };
		},
	};
});

vi.mock('../middleware/rate-limiter-global.js', () => {
	return { rateLimiterGlobal: {} };
});

vi.mock('../middleware/rate-limiter-ip.js', () => {
	return { rateLimiter: {} };
});

vi.mock('../storage/index.js', () => {
	return {
		getStorage: async () => {
			return {
				location: () => {
					return {
						write: async () => undefined,
						read: async () => Readable.from(['check']),
						delete: async () => undefined,
					};
				},
			};
		},
	};
});

vi.mock('../server.js', () => {
	return { SERVER_ONLINE: true };
});

vi.mock('./settings.js', () => {
	return {
		SettingsService: class {
			readSingleton = async () => null;
		},
	};
});

vi.mock('../outstanding-migrations.js', () => {
	return { outstandingMigrationsHoldingHealth: () => holding.value };
});

interface PoolReading {
	failedWorkers: number;
	onlineWorkers: number;
	targetWorkers: number;
}

const pool: { value: PoolReading | null; cameUp: boolean } = {
	value: null,
	cameUp: true,
};

vi.mock('../processes/lib/pool-health.js', () => {
	return {
		poolHealthReading: () => pool.value,
		poolHasComeUp: () => pool.cameUp,
	};
});

async function healthOf(accountability: { admin: boolean } | null) {
	vi.resetModules();
	const { ServerService } = await import('./server.js');

	return await new ServerService({
		accountability: accountability as any,
		schema: { collections: {}, relations: [] } as any,
	}).health();
}

describe('ServerService health', () => {
	beforeEach(() => {
		mockEnv['DB_CLIENT'] = 'pg';
		mockEnv['CACHE_ENABLED'] = false;
		mockEnv['RATE_LIMITER_ENABLED'] = false;
		mockEnv['RATE_LIMITER_GLOBAL_ENABLED'] = false;
		mockEnv['STORAGE_LOCATIONS'] = [];
		mockEnv['EMAIL_TRANSPORT'] = 'sendmail';
		mockEnv['PUBLIC_URL'] = 'http://localhost:8055';
		holding.value = [];
		pool.value = null;
		pool.cameUp = true;
	});

	afterEach(() => {
		vi.clearAllMocks();
	});

	it('reports no migrations problem when nothing is outstanding', async () => {
		const data = await healthOf({ admin: true });

		expect(data['status']).not.toBe('error');
		expect(data['checks']['migrations']).toBeUndefined();
	});

	it('reports error while a migration is outstanding', async () => {
		holding.value = ['20990101A'];

		const data = await healthOf({ admin: true });

		expect(data['status']).toBe('error');
	});

	it('names the outstanding migrations to an admin', async () => {
		holding.value = ['20990101A', '20990102A'];

		const data = await healthOf({ admin: true });

		expect(data['checks']['migrations']).toEqual([
			{
				componentType: 'datastore',
				status: 'error',
				observedValue: '20990101A, 20990102A',
				output: 'Database migrations have not all been run',
			},
		]);
	});

	it('reports error while the reading is still unknown', async () => {
		holding.value = undefined;

		const data = await healthOf({ admin: true });

		expect(data['status']).toBe('error');
		expect(data['checks']['migrations'][0].observedValue).toBe('unknown');
	});

	it('says nothing about the pool while nothing has reported one', async () => {
		const data = await healthOf({ admin: true });

		expect(data['checks']['processes:pool']).toBeUndefined();
		expect(data['status']).toBe('ok');
	});

	it('says nothing about a pool the supervisor is keeping whole', async () => {
		pool.value = { failedWorkers: 0, onlineWorkers: 4, targetWorkers: 4 };

		const data = await healthOf({ admin: true });

		expect(data['checks']['processes:pool']).toBeUndefined();
		expect(data['status']).toBe('ok');
	});

	it('warns for the workers the supervisor could not keep running', async () => {
		pool.value = { failedWorkers: 2, onlineWorkers: 3, targetWorkers: 5 };

		const data = await healthOf({ admin: true });

		// A warning, so the 200 stands: the workers this one answers for are
		// serving, and a platform reading an error takes them out with it.
		expect(data['status']).toBe('warn');

		expect(data['checks']['processes:pool']).toEqual([
			{
				componentType: 'system',
				status: 'warn',
				observedValue: 2,
				observedUnit: 'workers',
				output: 'The supervisor could not keep every worker running',
			},
		]);
	});

	it('holds a deployment whose pool has not come up', async () => {
		pool.cameUp = false;
		pool.value = { failedWorkers: 0, onlineWorkers: 1, targetWorkers: 4 };

		const data = await healthOf({ admin: true });

		// An error, so a platform gating its switchover on this leaves the
		// previous deployment serving rather than moving traffic onto a
		// fraction of the pool that was asked for.
		expect(data['status']).toBe('error');

		expect(data['checks']['processes:pool']).toEqual([
			{
				componentType: 'system',
				status: 'error',
				observedValue: 1,
				observedUnit: 'workers',
				output: 'The pool has not reached the size it serves with',
			},
		]);
	});

	it('holds a pool it has not heard anything about at all', async () => {
		pool.cameUp = false;

		const data = await healthOf({ admin: true });

		// A deployment that asked for a prewarm and has heard nothing knows
		// less than one that has: it cannot report itself ready on that.
		expect(data['status']).toBe('error');
		expect(data['checks']['processes:pool'][0].observedValue).toBe(0);
	});

	it('leaves an outstanding migration the error it is', async () => {
		holding.value = ['20990101A'];
		pool.value = { failedWorkers: 2, onlineWorkers: 3, targetWorkers: 5 };

		const data = await healthOf({ admin: true });

		expect(data['status']).toBe('error');
		expect(data['checks']['processes:pool']).toHaveLength(1);
	});

	it.each([
		{ healthcheckThreshold: 40, threshold: 40 },
		{ healthcheckThreshold: undefined, threshold: 150 },
	])(oneLine`
		gives the cache check a threshold of $threshold under
		CACHE_HEALTHCHECK_THRESHOLD $healthcheckThreshold
	`, async ({ healthcheckThreshold, threshold }) => {
		mockEnv['CACHE_STORE'] = 'redis';
		mockEnv['CACHE_HEALTHCHECK_THRESHOLD'] = healthcheckThreshold;

		const data = await healthOf({ admin: true });

		delete mockEnv['CACHE_STORE'];
		delete mockEnv['CACHE_HEALTHCHECK_THRESHOLD'];

		expect(data['checks']['cache:responseTime'][0]['threshold'])
			.toBe(threshold);
	});

	it('tells a non-admin only the status', async () => {
		holding.value = ['20990101A'];

		expect(await healthOf(null)).toEqual({ status: 'error' });
	});
});

describe('ServerService serverInfo', () => {
	afterEach(() => {
		delete mockEnv['MARKETPLACE_ENABLED'];
		delete mockEnv['EMAIL_FROM'];
		delete mockEnv['SUPPORT_ADDRESS'];
		delete mockEnv['USER_IDENTITY_DELETE_ALLOWED'];
	});

	it.each([
		{ marketplaceEnabled: undefined, marketplace: false },
		{ marketplaceEnabled: false, marketplace: false },
		{ marketplaceEnabled: true, marketplace: true },
	])(oneLine`
		tells a user the Marketplace is $marketplace under MARKETPLACE_ENABLED
		$marketplaceEnabled
	`, async ({ marketplaceEnabled, marketplace }) => {
		mockEnv['MARKETPLACE_ENABLED'] = marketplaceEnabled;
		vi.resetModules();
		const { ServerService } = await import('./server.js');

		const info = await new ServerService({
			accountability: { user: 'user-id', admin: true } as any,
			schema: { collections: {}, relations: [] } as any,
		}).serverInfo();

		expect(info['extensions']).toEqual({ limit: null, marketplace });
	});

	// 9 A: a variable of its own, the sender is a no-reply address
	it.each([
		{
			administratorAddress: 'hello@proton.me',
			mailSender: 'no-reply@proton.me',
			supportAddress: 'hello@proton.me',
		},
		{
			administratorAddress: undefined,
			mailSender: 'no-reply@proton.me',
			supportAddress: null,
		},
	])(oneLine`
		tells a visitor to write to $supportAddress under SUPPORT_ADDRESS
		$administratorAddress
	`, async ({ administratorAddress, mailSender, supportAddress }) => {
		mockEnv['SUPPORT_ADDRESS'] = administratorAddress;
		mockEnv['EMAIL_FROM'] = mailSender;
		vi.resetModules();
		const { ServerService } = await import('./server.js');

		const info = await new ServerService({
			accountability: null,
			schema: { collections: {}, relations: [] } as any,
		}).serverInfo();

		expect(info['supportAddress']).toBe(supportAddress);
	});

	// 46 B: a front hides the deletes the api refuses
	it.each([true, false])(oneLine`
		tells a visitor USER_IDENTITY_DELETE_ALLOWED %s
	`, async (userIdentityDeleteAllowed) => {
		mockEnv['USER_IDENTITY_DELETE_ALLOWED'] = userIdentityDeleteAllowed;
		vi.resetModules();
		const { ServerService } = await import('./server.js');

		const info = await new ServerService({
			accountability: null,
			schema: { collections: {}, relations: [] } as any,
		}).serverInfo();

		expect(info['userIdentityDeleteAllowed']).toBe(userIdentityDeleteAllowed);
	});
});
