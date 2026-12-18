// Reads and plants directus_extensions rows, because the routes that
// write them need rows no HTTP route creates: a registry install needs the
// marketplace. Makes and removes the throwaway folders an uninstall must
// leave in place.
//
//   GET    /                   — this extension's own settings row.
//   POST   /registry-rows      — plants a registry row for `folder`.
//   GET    /registry-rows/:id  — that row, or null once it is gone.
//   POST   /folders            — makes the folder `name`, holding a `kept` file,
//                                in the instance's working directory.
//   GET    /folders/:name      — the files that folder holds, or null once gone.
//   DELETE /folders/:name      — removes that folder.
//
// A package of its own rather than a bundle entry: toggling its row would
// otherwise switch every harness endpoint off with it.
//
// Routes here have no asyncHandler around them, so an escaping rejection
// would exit the shared test server: every one answers with a status instead.

import { randomUUID } from 'node:crypto';
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const PACKAGE_NAME = 'extension-settings-probe';
const ROW_COLUMNS = ['id', 'folder', 'source', 'bundle'];

// The only folders this probe makes or removes: a scenario's own.
const THROWAWAY_FOLDER_NAME = /^tmp-[0-9a-f-]+$/;

export default {
	id: PACKAGE_NAME,
	handler(router, { database }) {
		function answerWith(readAnswer) {
			return async (req, res) => {
				if (!req.accountability?.admin) {
					return res.status(403).json({ errors: [{ message: 'admin only' }] });
				}

				try {
					return res.json({ data: (await readAnswer(req)) ?? null });
				}
				catch (error) {
					return res.status(500).json({ errors: [{ message: error.message }] });
				}
			};
		}

		function readRowById(rowId) {
			return database('directus_extensions')
				.select(ROW_COLUMNS)
				.where('id', rowId)
				.first();
		}

		router.get('/', answerWith(() => {
			return database('directus_extensions')
				.select(ROW_COLUMNS)
				.where({ folder: PACKAGE_NAME, source: 'module' })
				.first();
		}));

		router.post('/registry-rows', answerWith(async (req) => {
			const rowId = randomUUID();

			await database('directus_extensions').insert({
				id: rowId,
				enabled: true,
				source: 'registry',
				bundle: null,
				folder: req.body.folder,
			});

			return readRowById(rowId);
		}));

		router.get('/registry-rows/:id', answerWith((req) => {
			return readRowById(req.params.id);
		}));

		function throwawayFolderPath(folderName) {
			if (!THROWAWAY_FOLDER_NAME.test(folderName)) {
				throw new Error(
					`${JSON.stringify(folderName)} is not a throwaway folder name`,
				);
			}

			return join(process.cwd(), folderName);
		}

		router.post('/folders', answerWith(async (req) => {
			const folderPath = throwawayFolderPath(req.body.name);

			await mkdir(folderPath, { recursive: true });
			await writeFile(join(folderPath, 'kept'), '');

			return { files: await readdir(folderPath) };
		}));

		router.get('/folders/:name', answerWith(async (req) => {
			const folderPath = throwawayFolderPath(req.params.name);

			try {
				return { files: await readdir(folderPath) };
			}
			catch (error) {
				if (error.code === 'ENOENT') {
					return null;
				}

				throw error;
			}
		}));

		router.delete('/folders/:name', answerWith(async (req) => {
			await rm(throwawayFolderPath(req.params.name), { recursive: true });

			return null;
		}));
	},
};
