import express from 'express';
import { respond } from '../middleware/respond.js';
import useCollection from '../middleware/use-collection.js';
import { validateBatch } from '../middleware/validate-batch.js';
import { MetaService } from '../services/meta.js';
import { AuthEventsService } from '../services/auth-events.js';
import asyncHandler from '../utils/async-handler.js';

const router = express.Router();

router.use(useCollection('directus_auth_events'));

const readHandler = asyncHandler(async (req, res, next) => {
	const service = new AuthEventsService({
		accountability: req.accountability,
		schema: req.schema,
	});

	const metaService = new MetaService({
		accountability: req.accountability,
		schema: req.schema,
	});

	const eventRecords = await service.readByQuery(req.sanitizedQuery);

	const eventMeta = await metaService.getMetaForQuery(
		'directus_auth_events',
		req.sanitizedQuery,
	);

	res.locals['payload'] = { data: eventRecords || null, meta: eventMeta };
	return next();
});

router.get('/', validateBatch('read'), readHandler, respond);
router.search('/', validateBatch('read'), readHandler, respond);

router.get(
	'/:pk',
	asyncHandler(async (req, res, next) => {
		const service = new AuthEventsService({
			accountability: req.accountability,
			schema: req.schema,
		});

		const eventRecord = await service.readOne(req.params['pk']!, req.sanitizedQuery);

		res.locals['payload'] = { data: eventRecord || null };
		return next();
	}),
	respond,
);

export default router;
