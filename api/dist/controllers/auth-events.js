import async_handler_default from "../utils/async-handler.js";
import { AuthEventsService } from "../services/auth-events.js";
import { MetaService } from "../services/meta.js";
import { respond } from "../middleware/respond.js";
import use_collection_default from "../middleware/use-collection.js";
import { validateBatch } from "../middleware/validate-batch.js";
import express from "express";

//#region src/controllers/auth-events.ts
const router = express.Router();
router.use(use_collection_default("directus_auth_events"));
const readHandler = async_handler_default(async (req, res, next) => {
	const service = new AuthEventsService({
		accountability: req.accountability,
		schema: req.schema
	});
	const metaService = new MetaService({
		accountability: req.accountability,
		schema: req.schema
	});
	const eventRecords = await service.readByQuery(req.sanitizedQuery);
	const eventMeta = await metaService.getMetaForQuery("directus_auth_events", req.sanitizedQuery);
	res.locals["payload"] = {
		data: eventRecords || null,
		meta: eventMeta
	};
	return next();
});
router.get("/", validateBatch("read"), readHandler, respond);
router.search("/", validateBatch("read"), readHandler, respond);
router.get("/:pk", async_handler_default(async (req, res, next) => {
	const eventRecord = await new AuthEventsService({
		accountability: req.accountability,
		schema: req.schema
	}).readOne(req.params["pk"], req.sanitizedQuery);
	res.locals["payload"] = { data: eventRecord || null };
	return next();
}), respond);
var auth_events_default = router;

//#endregion
export { auth_events_default as default };