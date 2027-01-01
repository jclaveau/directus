// Calls a service built with a `querySyntaxVersion` (query-syntax-version.feature).
//
//   POST /query-syntax-version-probe/run
//     {
//       service: 'ItemsService' | 'VersionsService',
//       collection,
//       query_syntax_version,
//       calls: [[<method name>, ...args]],
//     }
//   → 200 { data: [<each call's output>] }
//   → <the error's status, else 500> { message } when building the service or
//     a call throws
//
// Routes here have no asyncHandler around them, so an escaping rejection would
// exit the process and take the whole shard with it: every one answers with a
// status instead of throwing.

function buildService(services, serviceName, collection, serviceOptions) {
	if (serviceName === 'ItemsService') {
		return new services.ItemsService(collection, serviceOptions);
	}

	if (serviceName === 'VersionsService') {
		return new services.VersionsService(serviceOptions);
	}

	throw new Error(`The probe builds no service ${JSON.stringify(serviceName)}`);
}

export default function registerEndpoint(router, { services }) {
	router.post('/run', async (req, res) => {
		const {
			service: serviceName,
			collection,
			query_syntax_version: querySyntaxVersion,
			calls,
		} = req.body;

		try {
			const builtService = buildService(services, serviceName, collection, {
				schema: req.schema,
				accountability: req.accountability,
				querySyntaxVersion,
			});

			const callOutputs = [];

			for (const [methodName, ...methodArgs] of calls) {
				callOutputs.push(await builtService[methodName](...methodArgs));
			}

			res.json({ data: callOutputs });
		}
		catch (callError) {
			res.status(callError?.status ?? 500)
				.json({ message: callError?.message ?? null });
		}
	});
}
