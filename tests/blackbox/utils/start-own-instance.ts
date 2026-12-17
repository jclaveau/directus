import config, { getUrl, paths } from '@common/config';
import type { Vendor } from '@common/get-dbs-to-test';
import { awaitDirectusConnection } from '@utils/await-connection';
import { freePortOfWorker } from '@utils/free-port-of-worker';
import { stopSpawnedInstance } from '@utils/stop-spawned-instance';
import { type ChildProcess, spawn } from 'child_process';
import { cloneDeep } from 'lodash-es';
import { afterAll, beforeAll } from 'vitest';

/**
 * Starts an instance of the feature's own on the vendor's database, its env
 * the shared instance's with `instanceEnv` over it. Returns its url, known
 * once the instance listens. Call it inside the vendor's describe, as it
 * registers the instance's hooks there.
 */
export function startOwnInstance(
	vendor: Vendor,
	instanceEnv: Record<string, string>,
	afterListen?: (instanceUrl: string) => Promise<void>,
) {
	const env = cloneDeep(config.envs);
	let ownInstance: ChildProcess;

	beforeAll(async () => {
		const port = await freePortOfWorker();
		env[vendor].PORT = String(port);
		env[vendor]['PUBLIC_URL'] = getUrl(vendor, env);
		Object.assign(env[vendor], instanceEnv);

		// Its output is not read, so it is not piped: a full pipe stalls the
		// instance's synchronous log writes, and every request with them.
		ownInstance = spawn('node', [paths.cli, 'start'], {
			cwd: paths.cwd,
			stdio: 'ignore',
			env: env[vendor],
		});

		await awaitDirectusConnection(port);
		await afterListen?.(getUrl(vendor, env));
	}, 60_000);

	afterAll(() => {
		return stopSpawnedInstance(ownInstance);
	}, 60_000);

	return () => getUrl(vendor, env);
}
