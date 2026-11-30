import config, { getUrl, paths } from '@common/config';
import {
	CreateCollections,
	CreateFieldM2O,
	CreateFieldO2M,
	CreateItem,
	DeleteCollection,
} from '@common/functions';
import vendors from '@common/get-dbs-to-test';
import { USER } from '@common/variables';
import { awaitDirectusConnection } from '@utils/await-connection';
import { oneLine } from '@directus/utils';
import { ChildProcess, spawn } from 'child_process';
import { freePortOfWorker } from '@utils/free-port-of-worker';
import { cloneDeep } from 'lodash-es';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// The planner's review-round read, reduced to the shapes that fell bare after
// #438 while #402 had pinned every one of them:
//
// - an o2m aliased twice with a `deep` sort and `_limit: 1` (`start`/`end` over
//   `days`): the field map files the node under its alias, which names no
//   relation until it is read back through the field it stands for;
// - a to-many node sorted through to-one hops (`part.course.sort`) it also
//   projects: nested whole, the sort reorders rows the key pins name, and only
//   a node its limit cut depends on a row the read never carried;
// - a collection reached by an m2o (`time_slots.part`) and by the o2m hanging
//   off that very row's own parent (`part.course.parts`), where the o2m's
//   parent-key slice names every m2o-reached row too.
//
// The non-admin reads under a per-row case on every collection. A case on an
// m2o node's own columns keeps that node bare (a withheld parent is a null slot
// no key pin names), so only the to-many children and the root are pinned there.
const OWNER = 'npb_owner';
const TU = 'npb_tu';
const RR = 'npb_rr';
const DAY = 'npb_day';
const CFG = 'npb_cfg';
const MR = 'npb_mr';
const TS = 'npb_ts';
const PART = 'npb_part';
const COURSE = 'npb_course';
const cacheStatusHeader = 'x-cache-status';
const cacheTagsHeader = 'x-scoped-cache-tags';

describe(oneLine`
	a read's nested paths keep their pins where the nested rows bound them
`, () => {
	describe.each(vendors)('%s', (vendor) => {
		const env = cloneDeep(config.envs);
		env[vendor]['CACHE_ENABLED'] = 'true';
		env[vendor]['CACHE_STATUS_HEADER'] = cacheStatusHeader;
		env[vendor]['CACHE_TAGS_HEADER'] = cacheTagsHeader;
		env[vendor]['CACHE_AUTO_PURGE'] = 'true';
		env[vendor]['CACHE_AUTO_PURGE_MODE'] = 'scoped';
		env[vendor]['CACHE_STORE'] = 'redis';
		env[vendor]['REDIS_HOST'] = 'localhost';
		env[vendor]['REDIS_PORT'] = '6108';
		env[vendor]['CACHE_NAMESPACE'] = `directus-nested-paths-not-bare-${vendor}`;
		// The suite default is 5; the configuration read nests six hops deep.
		env[vendor]['MAX_RELATIONAL_DEPTH'] = '15';

		let instance: ChildProcess;
		let tuId: number;
		let rrId: number;
		let mrId: number;
		let orphanRrId: number;
		let orphanMrId: number;
		let courseIds: number[];
		const userToken = `npb-${vendor}-00000000000000000000000000`;
		const admin = `Bearer ${USER.ADMIN.TOKEN}`;
		const asUser = `Bearer ${userToken}`;

		beforeAll(async () => {
			await CreateCollections(vendor, {
				collections: [
					{
						collection: OWNER,
						fields: [{ field: 'user', type: 'string', meta: {} }],
					},
					{
						collection: TU,
						meta: { scoped_cache_fields: ['owner.user'] },
						fields: [{ field: 'name', type: 'string', meta: {} }],
					},
					{
						collection: RR,
						meta: { scoped_cache_fields: ['tu', 'tu.owner.user'] },
						fields: [{ field: 'name', type: 'string', meta: {} }],
					},
					{
						collection: DAY,
						meta: { scoped_cache_fields: ['rr'] },
						fields: [{ field: 'date', type: 'string', meta: {} }],
					},
					{
						collection: CFG,
						meta: { scoped_cache_fields: ['item'] },
						fields: [
							{ field: 'collection', type: 'string', meta: {} },
							{ field: 'item', type: 'integer', meta: {} },
						],
					},
					{
						collection: MR,
						meta: { scoped_cache_fields: ['tu', 'user_created'] },
						fields: [{ field: 'user_created', type: 'string', meta: {} }],
					},
					{
						collection: TS,
						meta: { scoped_cache_fields: ['mr', 'part'] },
						fields: [{ field: 'note', type: 'string', meta: {} }],
					},
					{
						collection: PART,
						meta: { scoped_cache_fields: ['course'] },
						fields: [
							{ field: 'name', type: 'string', meta: {} },
							{ field: 'sort', type: 'integer', meta: {} },
						],
					},
					{
						collection: COURSE,
						meta: { scoped_cache_fields: ['tu'] },
						fields: [
							{ field: 'name', type: 'string', meta: {} },
							{ field: 'sort', type: 'integer', meta: {} },
						],
					},
				],
			});

			await CreateFieldM2O(vendor, {
				collection: TU,
				field: 'owner',
				otherCollection: OWNER,
			});

			await CreateFieldM2O(vendor, {
				collection: RR,
				field: 'tu',
				otherCollection: TU,
			});

			await CreateFieldO2M(vendor, {
				collection: RR,
				field: 'days',
				otherCollection: DAY,
				otherField: 'rr',
			});

			await CreateFieldM2O(vendor, {
				collection: CFG,
				field: 'mr',
				otherCollection: MR,
			});

			await CreateFieldM2O(vendor, {
				collection: MR,
				field: 'tu',
				otherCollection: TU,
			});

			await CreateFieldO2M(vendor, {
				collection: MR,
				field: 'time_slots',
				otherCollection: TS,
				otherField: 'mr',
			});

			await CreateFieldM2O(vendor, {
				collection: TS,
				field: 'part',
				otherCollection: PART,
			});

			await CreateFieldM2O(vendor, {
				collection: COURSE,
				field: 'tu',
				otherCollection: TU,
			});

			await CreateFieldO2M(vendor, {
				collection: COURSE,
				field: 'parts',
				otherCollection: PART,
				otherField: 'course',
			});

			const userResponse = await request(getUrl(vendor, env))
				.post('/users')
				.set('Authorization', admin)
				.send({
					first_name: 'nested paths user',
					token: userToken,
					password: 'user-password',
					identities: [{ kind: 'password', value: `${userToken}@example.com` }],
					policies: {
						create: [{
							policy: {
								name: 'nested paths policy',
								app_access: true,
								permissions: {
									// A per-row filter on every collection, so each node reads
									// under a case the way the planner's ownership policies do.
									create: [OWNER, TU, RR, DAY, CFG, MR, TS, PART, COURSE].map(
										(collection) => {
											return {
												policy: '+',
												permissions: { id: { _nnull: true } },
												validation: null,
												fields: ['*'],
												presets: null,
												collection,
												action: 'read',
											};
										},
									),
									update: [],
									delete: [],
								},
							},
						}],
						update: [],
						delete: [],
					},
				});

			if (!userResponse.ok) {
				throw new Error(
					`Could not create user: ${JSON.stringify(userResponse.body)}`,
				);
			}

			const owners = await CreateItem(vendor, {
				collection: OWNER,
				item: [{ user: 'u1' }],
			});

			const tus = await CreateItem(vendor, {
				collection: TU,
				item: [{ name: 'UE 1', owner: owners[0].id }],
			});

			tuId = tus[0].id;

			const rrs = await CreateItem(vendor, {
				collection: RR,
				item: [{ name: 'round', tu: tuId }],
			});

			rrId = rrs[0].id;

			await CreateItem(vendor, {
				collection: DAY,
				item: [
					{ date: '2023-11-17', rr: rrId },
					{ date: '2023-11-19', rr: rrId },
				],
			});

			const mrs = await CreateItem(vendor, {
				collection: MR,
				item: [{ tu: tuId, user_created: 'u1' }],
			});

			mrId = mrs[0].id;

			await CreateItem(vendor, {
				collection: CFG,
				item: [{ collection: RR, item: rrId, mr: mrId }],
			});

			const courses = await CreateItem(vendor, {
				collection: COURSE,
				item: [1, 2, 3].map((sort) => {
					return { name: `Course 1-${sort}`, sort, tu: tuId };
				}),
			});

			courseIds = courses.map((course: { id: number }) => course.id);

			const parts = await CreateItem(vendor, {
				collection: PART,
				item: courseIds.map((course) => ({ name: 'Partie 1', sort: 1, course })),
			});

			await CreateItem(vendor, {
				collection: TS,
				item: parts.map((part: { id: number }) => ({ mr: mrId, part: part.id })),
			});

			// A second round whose only time slot points at a part of no course.
			const orphanRounds = await CreateItem(vendor, {
				collection: RR,
				item: [{ name: 'orphan round', tu: tuId }],
			});

			orphanRrId = orphanRounds[0].id;

			const orphanMrs = await CreateItem(vendor, {
				collection: MR,
				item: [{ tu: tuId, user_created: 'u1' }],
			});

			orphanMrId = orphanMrs[0].id;

			await CreateItem(vendor, {
				collection: CFG,
				item: [{ collection: RR, item: orphanRrId, mr: orphanMrId }],
			});

			const orphanParts = await CreateItem(vendor, {
				collection: PART,
				item: [{ name: 'Partie orpheline', sort: 1, course: null }],
			});

			await CreateItem(vendor, {
				collection: TS,
				item: [{ mr: orphanMrId, part: orphanParts[0].id }],
			});

			const port = await freePortOfWorker();
			env[vendor].PORT = String(port);

			instance = spawn('node', [paths.cli, 'start'], {
				cwd: paths.cwd,
				env: env[vendor],
			});

			await awaitDirectusConnection(port);
		}, 60_000);

		afterAll(async () => {
			instance?.kill();

			for (const collection of [TS, PART, COURSE, CFG, MR, DAY, RR, TU, OWNER]) {
				await DeleteCollection(vendor, { collection });
			}
		});

		async function tagsOf(
			name: string,
			path: string,
			query: Record<string, string>,
			authorization: string,
		): Promise<string> {
			await request(getUrl(vendor, env))
				.post('/utils/cache/clear')
				.set('Authorization', admin);

			const response = await request(getUrl(vendor, env))
				.get(path)
				.query(query)
				.set('Authorization', authorization);

			expect(response.status, name).toBe(200);
			expect(response.body.data.length, `${name}: rows`).toBeGreaterThan(0);

			return response.headers[cacheTagsHeader];
		}

		// The whole list, sorted, in the failure message: what a red case pinned.
		function whatItPinned(tags: string): string {
			return tags
				.split(', ')
				.sort()
				.join(', ');
		}

		function expectNotBare(tags: string, collection: string, name: string) {
			expect(tags, `${name}: ${collection} bare — ${whatItPinned(tags)}`)
				.not.toMatch(new RegExp(`(^|, )${collection}(,|$)`));
		}

		function expectSlice(tags: string, slice: string, name: string) {
			expect(tags, `${name}: ${slice} missing — ${whatItPinned(tags)}`)
				.toMatch(new RegExp(`(^|, )${slice}(,|$)`));
		}

		function expectBare(tags: string, collection: string, name: string) {
			expect(tags, `${name}: ${collection} pinned — ${whatItPinned(tags)}`)
				.toMatch(new RegExp(`(^|, )${collection}(,|$)`));
		}

		const roundReadQueries = {
			'days only': {
				fields: 'id,tu,days.date',
				deep: JSON.stringify({ days: { _sort: 'date' } }),
			},
			'aliases under a limit': {
				fields: 'id,tu,days.date,start.date,end.date',
				'alias[start]': 'days',
				'alias[end]': 'days',
				deep: JSON.stringify({
					days: { _sort: 'date' },
					start: { _sort: 'date', _limit: 1 },
					end: { _sort: '-date', _limit: 1 },
				}),
			},
			'aliases without a limit': {
				fields: 'id,tu,days.date,start.date,end.date',
				'alias[start]': 'days',
				'alias[end]': 'days',
				deep: JSON.stringify({
					days: { _sort: 'date' },
					start: { _sort: 'date' },
					end: { _sort: '-date' },
				}),
			},
		};

		describe.each([
			['as admin', () => admin],
			['as the owner', () => asUser],
		])('%s', (who, authorization) => {
			it.each(Object.entries(roundReadQueries))(oneLine`
				pins the days of a round read by its teaching unit: %s
			`, async (shape, query) => {
				const name = `round ${shape} ${who}`;

				const tags = await tagsOf(name, `/items/${RR}`, {
					...query,
					'filter[tu][id][_eq]': String(tuId),
				}, authorization());

				expectSlice(tags, `${DAY}:rr=${rrId}`, name);
				expectNotBare(tags, DAY, name);
				expectNotBare(tags, TU, name);
				expectNotBare(tags, OWNER, name);
			});

			const cfgFields = [
				'item',
				'mr.id',
				'mr.user_created',
				'mr.time_slots.*',
				'mr.time_slots.part.*',
				'mr.time_slots.part.course.*',
			];

			const withParts = [...cfgFields, 'mr.time_slots.part.course.parts.*'];

			const timeSlotsQuery = (node: Record<string, unknown>) => {
				return JSON.stringify({ mr: { time_slots: node } });
			};

			const sortedThroughCourse = (node: Record<string, unknown> = {}) => {
				return timeSlotsQuery({
					_sort: ['part.course.sort', 'part.sort', 'id'],
					...node,
				});
			};

			const configurationRead = async (
				shape: string,
				fields: string[],
				deep: string | undefined,
				round = rrId,
			): Promise<[string, string]> => {
				const name = `configuration ${shape} ${who}`;

				const query: Record<string, string> = {
					fields: fields.join(','),
					'filter[collection][_eq]': RR,
					'filter[item][_in]': String(round),
				};

				if (deep !== undefined) {
					query['deep'] = deep;
				}

				const tags = await tagsOf(name, `/items/${CFG}`, query, authorization());

				expectSlice(tags, `${CFG}:item=${round}`, name);
				expectNotBare(tags, TS, name);
				expectNotBare(tags, TU, name);

				return [tags, name];
			};

			it.each([
				['unsorted, no parts', cfgFields, undefined],
				['sorted by id, no parts', cfgFields, timeSlotsQuery({ _sort: ['id'] })],
				// The cut only matters to a sort reaching through the time slots.
				[
					'sorted by id, cut at the limit',
					cfgFields,
					timeSlotsQuery({ _sort: ['id'], _limit: 3 }),
				],
				['sorted through the course, no parts', cfgFields, sortedThroughCourse()],
				['unsorted, with parts', withParts, undefined],
				['sorted through the course, with parts', withParts, sortedThroughCourse()],
				// Three time slots under a limit of four: nested whole.
				[
					'sorted through the course, under a limit',
					withParts,
					sortedThroughCourse({ _limit: 4 }),
				],
				[
					'sorted through the course, with no limit',
					withParts,
					sortedThroughCourse({ _limit: -1 }),
				],
			])(oneLine`
				pins the time slots, parts and courses a configuration read nests: %s
			`, async (shape, fields, deep) => {
				const [tags, name] = await configurationRead(shape, fields, deep);

				expectSlice(tags, `${TS}:mr=${mrId}`, name);

				// The row case on each m2o node keeps it bare for the non-admin.
				if (who !== 'as admin') {
					return;
				}

				for (const collection of [MR, PART, COURSE]) {
					expectNotBare(tags, collection, name);
				}

				for (const course of courseIds) {
					expectSlice(tags, `${COURSE}:id=${course}`, name);
					expectSlice(tags, `${PART}:course=${course}`, name);
				}
			});

			it.each([
				// Three time slots at a limit of three: one more may hide behind the cut.
				['cut at the limit', { _limit: 3 }],
				['on a later page', { _limit: 5, _page: 2 }],
				['past an offset', { _limit: 5, _offset: 1 }],
			])(oneLine`
				bares the parts and courses a configuration read sorts through when
				the time slots are %s
			`, async (cut, node) => {
				const [tags, name] = await configurationRead(
					`sorted through the course, ${cut}`,
					withParts,
					sortedThroughCourse(node),
				);

				expectSlice(tags, `${TS}:mr=${mrId}`, name);
				expectBare(tags, PART, name);
				expectBare(tags, COURSE, name);
			});

			it(oneLine`
				bares the parts when a time slot's part hangs off no course, so the
				parts o2m under the course names it in no slice
			`, async () => {
				const [tags, name] = await configurationRead(
					'orphan part, with parts',
					withParts,
					undefined,
					orphanRrId,
				);

				expectSlice(tags, `${TS}:mr=${orphanMrId}`, name);
				expectBare(tags, PART, name);
			});
		});
	});
});
