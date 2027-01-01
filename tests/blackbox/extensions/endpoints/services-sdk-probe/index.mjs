// Runs @directus/sdk commands through `context.createServicesSdk`
// (services-sdk.feature).
//
//   POST /services-sdk-probe/run
//     { commands: [[<sdk command name>, ...args]], transaction, throw_after }
//   → 200 { data: [<each command's output>] }
//   → 500 { message } when a command throws, or after them all with
//     `throw_after`
//
// With `transaction`, the commands run on one `database.transaction()` the probe
// opens, so a throw rolls them all back; without it, on no knex, each command
// commits on its own.
//
// Routes here have no asyncHandler around them, so an escaping rejection would
// exit the process and take the whole shard with it: every one answers with a
// status instead of throwing.

import * as sdk from '@directus/sdk';

export default function registerEndpoint(
	router,
	{ createServicesSdk, database },
) {
	router.post('/run', async (req, res) => {
		const { commands, transaction, throw_after: throwAfter } = req.body;

		const runCommands = async (knex) => {
			const servicesSdk = createServicesSdk({
				schema: req.schema,
				accountability: req.accountability,
				knex,
			});

			const outputs = [];

			for (const [commandName, ...commandArgs] of commands) {
				outputs.push(await servicesSdk.request(sdk[commandName](...commandArgs)));
			}

			if (throwAfter) {
				throw new Error('The probe throws after its commands');
			}

			return outputs;
		};

		try {
			const outputs = transaction
				? await database.transaction(runCommands)
				: await runCommands(undefined);

			res.json({ data: outputs });
		}
		catch (error) {
			res.status(500).json({ message: error?.message ?? null });
		}
	});
}
