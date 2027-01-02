import { expect, test } from 'vitest';
import { sortAccountRows } from './sort-account-rows.js';

test('sorts the address flagged contact first, whatever its age', () => {
	expect(
		sortAccountRows([
			{ id: 'b', contact: false, date_created: '2026-01-01T10:00:00Z' },
			{ id: 'a', contact: true, date_created: '2026-02-01T10:00:00Z' },
		]),
	).toEqual([
		{ id: 'a', contact: true, date_created: '2026-02-01T10:00:00Z' },
		{ id: 'b', contact: false, date_created: '2026-01-01T10:00:00Z' },
	]);
});
