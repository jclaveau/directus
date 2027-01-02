import { expect, it } from 'vitest';
import { sleep } from '../../../../utils/sleep';

it('seeds', async () => {
	await sleep(3_000);
	expect(true).toBe(true);
});
