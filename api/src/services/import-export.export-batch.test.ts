import { useEnv } from '@directus/env';
import type { SchemaOverview } from '@directus/types';
import { oneLine } from '@directus/utils';
import type { Readable } from 'node:stream';
import { text as streamText } from 'node:stream/consumers';
import { afterEach, describe, expect, test, vi } from 'vitest';

const { readByQuery } = vi.hoisted(() => ({ readByQuery: vi.fn() }));

vi.mock('@directus/env', () => {
	return {
		useEnv: vi.fn(() => {
			return {
				EXPORT_BATCH_SIZE: 100,
				PUBLIC_URL: 'http://localhost:8055',
				STORAGE_LOCATIONS: ['local'],
			};
		}),
	};
});

vi.mock('../database/index.js', () => ({ default: vi.fn() }));

vi.mock('../logger/index.js', () => {
	return { useLogger: () => ({ error: vi.fn() }) };
});

vi.mock('../utils/transaction.js', () => {
	return {
		transaction: vi.fn(async (_knex: unknown, cb: (trx: unknown) => unknown) => {
			return cb({});
		}),
		queueAfterCommit: vi.fn(() => false),
	};
});

vi.mock('../utils/get-service.js', () => {
	return { getService: vi.fn(() => ({ readByQuery })) };
});

vi.mock('./address-rows-import.js', () => ({ AddressRowsImport: vi.fn() }));

vi.mock('./nested-address-rows-import.js', () => {
	return { NestedAddressRowsImport: vi.fn() };
});

vi.mock('./files.js', () => {
	return {
		FilesService: vi.fn(() => ({ uploadOne: vi.fn(async () => 1) })),
	};
});

vi.mock('./notifications.js', () => ({ NotificationsService: vi.fn() }));
vi.mock('./users.js', () => ({ UsersService: vi.fn() }));

import { FilesService } from './files.js';
import { ExportService } from './import-export.js';
import { NotificationsService } from './notifications.js';
import { UsersService } from './users.js';

describe('ExportService.exportToFile batch limit', () => {
	test(oneLine`
		a limit of 30 under an EXPORT_BATCH_SIZE of 100 reads one page of 30
	`, async () => {
		readByQuery
			.mockResolvedValueOnce([{ count: 50 }])
			.mockResolvedValueOnce([{ id: 1 }]);

		// as: the export reads neither knex nor the schema, both mocked
		await new ExportService({
			knex: {} as any,
			accountability: null,
			schema: {
				collections: { articles: { primary: 'id' } },
				relations: [],
			} as unknown as SchemaOverview,
		}).exportToFile('articles', { limit: 30 }, 'json');

		expect(readByQuery).toHaveBeenCalledTimes(2);

		expect(readByQuery).toHaveBeenLastCalledWith({
			limit: 30,
			offset: 0,
			sort: ['id'],
		});
	});
});

describe('ExportService.exportToFile notification', () => {
	afterEach(() => {
		vi.mocked(useEnv).mockReset();
	});

	test('names a user without a first name by their address', async () => {
		readByQuery
			.mockResolvedValueOnce([{ count: 1 }])
			.mockResolvedValueOnce([{ id: 1 }]);

		const readUser = vi.fn(async () => {
			return { emails: [{ address: 'ada@example.com', contact: true }] };
		});

		const createNotification = vi.fn();

		vi.mocked(FilesService).mockImplementationOnce(function () {
			return {
				uploadOne: async (exportStream: Readable) => {
					await streamText(exportStream);

					return 'file-1';
				},
			} as any;
		});

		vi.mocked(UsersService).mockImplementationOnce(function () {
			return { readOne: readUser } as any;
		});

		vi.mocked(NotificationsService).mockImplementationOnce(function () {
			return { createOne: createNotification } as any;
		});

		// as: the export reads neither knex nor the schema, both mocked
		await new ExportService({
			knex: {} as any,
			accountability: { user: 'user-ada' } as any,
			schema: {
				collections: { articles: { primary: 'id' } },
				relations: [],
			} as unknown as SchemaOverview,
		}).exportToFile('articles', { limit: 1 }, 'json');

		expect(readUser.mock.calls).toStrictEqual([['user-ada', {
			fields: [
				'first_name',
				'last_name',
				'emails.address',
				'emails.contact',
				'emails.date_created',
				'emails.id',
				'identities.kind',
				'identities.value',
				'identities.date_created',
				'identities.id',
			],
		}]]);

		expect(createNotification.mock.calls).toStrictEqual([[{
			recipient: 'user-ada',
			sender: 'user-ada',
			subject: 'Your export of articles is ready',
			message: `
Hello ada@example.com,

Your export of articles is ready.
`,
			collection: 'directus_files',
			item: 'file-1',
		}]]);
	});

	test('links the export inline, as upstream, under the switch (5)', async () => {
		vi.mocked(useEnv, { partial: true }).mockReturnValue({
			EXPORT_BATCH_SIZE: 100,
			PUBLIC_URL: 'http://localhost:8055',
			STORAGE_LOCATIONS: ['local'],
			USER_URLS_FALL_BACK_TO_ADMIN: true,
		});

		readByQuery
			.mockResolvedValueOnce([{ count: 1 }])
			.mockResolvedValueOnce([{ id: 1 }]);

		const createNotification = vi.fn();

		vi.mocked(FilesService).mockImplementationOnce(function () {
			return {
				uploadOne: async (exportStream: Readable) => {
					await streamText(exportStream);

					return 'file-1';
				},
			} as any;
		});

		vi.mocked(UsersService).mockImplementationOnce(function () {
			return {
				readOne: async () => ({ first_name: 'Ada', last_name: null }),
			} as any;
		});

		vi.mocked(NotificationsService).mockImplementationOnce(function () {
			return { createOne: createNotification } as any;
		});

		// as: the export reads neither knex nor the schema, both mocked
		await new ExportService({
			knex: {} as any,
			accountability: { user: 'user-ada' } as any,
			schema: {
				collections: { articles: { primary: 'id' } },
				relations: [],
			} as unknown as SchemaOverview,
		}).exportToFile('articles', { limit: 1 }, 'json');

		expect(createNotification.mock.calls).toStrictEqual([[{
			recipient: 'user-ada',
			sender: 'user-ada',
			subject: 'Your export of articles is ready',
			message: `
Hello Ada,

Your export of articles is ready. <a href="http://localhost:8055/admin/files/file-1">Click here to view.</a>
`,
			collection: 'directus_files',
			item: 'file-1',
		}]]);
	});
});
