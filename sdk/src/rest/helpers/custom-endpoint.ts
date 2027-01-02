import type { RequestOptions } from '@directus/types/sdk';
import type { RestCommand } from '../types.js';

export function customEndpoint<Output = unknown>(options: RequestOptions): RestCommand<Output, never> {
	return () => options;
}
