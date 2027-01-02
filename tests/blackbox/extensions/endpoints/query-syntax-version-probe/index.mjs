// Calls a service built with a `querySyntaxVersion` (query-syntax-version.feature,
// read-in-transaction.feature).
//
//   POST /query-syntax-version-probe/run
//     {
//       service: 'ItemsService' | 'VersionsService',
//       collection,
//       query_syntax_version,
//       transaction?: true,
//       as?: <user id>,
//       calls: [[<method name>, ...args]],
//     }
//   → 200 { data: [<each call's output>] }
//   → <the error's status, else 500> { message } when building the service or
//     a call throws
//
// - `transaction: true` runs the calls in one transaction, rolled back after
//   the last; a call throwing a Directus error answers `{ error: <its code> }`
//   as its output, and the calls after it still run.
// - `as` builds the service with that user's accountability, on the request's
//   ip: the user must have no role.
// - `[<Service>.<method>, ...args]` runs the method on a `<Service>` built with
//   the request's accountability; `[knex.insert, <table>, <row>]` inserts the
//   row through the calls' knex, so no service clears a cache after it, and
//   answers null.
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

async function accountabilityOf(database, requestAccountability, asUser) {
	if (asUser === undefined) {
		return requestAccountability;
	}

	const userRow = await database('directus_users')
		.select('role')
		.where({ id: asUser })
		.first();

	if (userRow === undefined) {
		throw new Error(`The probe finds no user ${JSON.stringify(asUser)}`);
	}

	if (userRow.role !== null) {
		throw new Error(
			`The probe runs as a user with no role: ${JSON.stringify(asUser)} has one`,
		);
	}

	return {
		...requestAccountability,
		user: asUser,
		role: null,
		roles: [],
		admin: false,
		app: false,
	};
}

async function runCall(callTarget, [methodName, ...methodArgs]) {
	const { builtService, services, schema, accountability, knex } = callTarget;

	if (methodName === 'knex.insert') {
		const [tableName, tableRow] = methodArgs;

		await knex(tableName).insert(tableRow);

		return null;
	}

	if (methodName.includes('.')) {
		const [otherServiceName, otherMethodName] = methodName.split('.');

		if (typeof services[otherServiceName] !== 'function') {
			throw new Error(
				`The probe builds no service ${JSON.stringify(otherServiceName)}`,
			);
		}

		const otherService = new services[otherServiceName]({
			schema,
			accountability,
			knex,
		});

		return otherService[otherMethodName](...methodArgs);
	}

	return builtService[methodName](...methodArgs);
}

async function runCalls(callTarget, calls, inTransaction) {
	const callOutputs = [];

	for (const probeCall of calls) {
		if (!inTransaction) {
			callOutputs.push(await runCall(callTarget, probeCall));

			continue;
		}

		try {
			callOutputs.push(await runCall(callTarget, probeCall));
		}
		catch (callError) {
			// Only a Directus error names a code; any other answers the request.
			if (typeof callError?.code !== 'string' || !callError?.status) {
				throw callError;
			}

			callOutputs.push({ error: callError.code });
		}
	}

	return callOutputs;
}

// Thrown after the last call, so the transaction rolls back.
class RollbackAfterLastCall extends Error {}

export default function registerEndpoint(router, { services, database }) {
	router.post('/run', async (req, res) => {
		const {
			service: serviceName,
			collection,
			query_syntax_version: querySyntaxVersion,
			transaction: inTransaction,
			as: asUser,
			calls,
		} = req.body;

		const runOn = async (knex) => {
			const serviceAccountability = await accountabilityOf(
				knex,
				req.accountability,
				asUser,
			);

			const builtService = buildService(services, serviceName, collection, {
				schema: req.schema,
				accountability: serviceAccountability,
				querySyntaxVersion,
				...(inTransaction === true && { knex }),
			});

			return runCalls(
				{
					builtService,
					services,
					schema: req.schema,
					accountability: req.accountability,
					knex,
				},
				calls,
				inTransaction === true,
			);
		};

		try {
			if (inTransaction !== true) {
				res.json({ data: await runOn(database) });

				return;
			}

			let callOutputs;

			try {
				await database.transaction(async (trx) => {
					callOutputs = await runOn(trx);

					throw new RollbackAfterLastCall();
				});
			}
			catch (transactionError) {
				if (!(transactionError instanceof RollbackAfterLastCall)) {
					throw transactionError;
				}
			}

			res.json({ data: callOutputs });
		}
		catch (callError) {
			res.status(callError?.status ?? 500)
				.json({ message: callError?.message ?? null });
		}
	});
}
