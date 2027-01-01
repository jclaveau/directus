import { afterEach, expect, test, vi } from 'vitest';
import { PermissionsService } from '../../services/permissions.js';
import { isParsedFilter } from '../../utils/parse-filter.js';
import { _fetchRawPermissions } from './fetch-raw-permissions.js';

vi.mock('../../services/permissions.js', () => {
	return {
		PermissionsService: vi.fn(function () {
			return { readByQuery: vi.fn().mockResolvedValue([]) };
		}),
	};
});

afterEach(() => {
	vi.clearAllMocks();
});

test('compares a collection $NOW as the text, its filter resolved', async () => {
	await _fetchRawPermissions(
		{ action: 'read', policies: ['policy-1'], collections: ['$NOW'] },
		{ knex: {} as any, schema: { collections: {}, relations: [] } },
	);

	const permissionsService = vi.mocked(PermissionsService).mock.results[0]!.value;

	expect(permissionsService.readByQuery).toHaveBeenCalledWith({
		filter: {
			_and: [
				{ policy: { _in: ['policy-1'] } },
				{ action: { _eq: 'read' } },
				{ collection: { _in: ['$NOW'] } },
			],
		},
		limit: -1,
	});

	const readQuery = permissionsService.readByQuery.mock.calls[0]![0];

	expect(isParsedFilter(readQuery.filter)).toBe(true);
});
