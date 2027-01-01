import { readItems } from '@directus/sdk';
import type { ApiExtensionContext, SchemaOverview } from '@directus/types';
import { expectTypeOf, test } from 'vitest';

const context = {} as ApiExtensionContext;

test('the context factory types the commands on the caller\'s schema', () => {
	const servicesSdk = context.createServicesSdk<{
		notes: { id: number; label: string }[];
	}>({ schema: {} as SchemaOverview, accountability: null });

	expectTypeOf(servicesSdk.request(readItems('notes', { fields: ['label'] })))
		.resolves
		.toEqualTypeOf<{ label: string }[]>();
});
