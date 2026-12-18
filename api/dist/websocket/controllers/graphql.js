import { pick } from "../../utils/lodash-es-used.js";
import { useLogger } from "../../logger/index.js";
import { emptyRequestState, requestStore } from "../../utils/request-store.js";
import { getSchema } from "../../utils/get-schema.js";
import { createDefaultAccountability } from "../../permissions/utils/create-default-accountability.js";
import { executingService } from "../../services/graphql/schema-cache.js";
import { getAddress } from "../../utils/get-address.js";
import { bindPubSub } from "../../services/graphql/subscription.js";
import { handleWebSocketError } from "../errors.js";
import { authenticateConnection } from "../authenticate.js";
import { ConnectionParams } from "../messages.js";
import { getMessageType } from "../utils/message.js";
import SocketController from "./base.js";
import { registerWebSocketEvents } from "./hooks.js";
import { GraphQLService } from "../../services/graphql/index.js";
import "../../services/index.js";
import { execute, subscribe } from "graphql";
import { CloseCode, MessageType, makeServer } from "graphql-ws";

//#region src/websocket/controllers/graphql.ts
const logger = useLogger();
async function createClientService(client) {
	return new GraphQLService({
		schema: await getSchema(),
		scope: "items",
		accountability: client.accountability
	});
}
function serviceOf({ contextValue }) {
	return contextValue.service;
}
var GraphQLSubscriptionController = class extends SocketController {
	gql;
	constructor(httpServer) {
		super(httpServer, "WEBSOCKETS_GRAPHQL");
		registerWebSocketEvents();
		this.server.on("connection", (ws, auth) => {
			this.bindEvents(this.createClient(ws, auth));
		});
		this.gql = makeServer({
			schema: async (ctx) => {
				return (await createClientService(ctx.extra.client)).getSchema();
			},
			context: async (ctx) => {
				return { service: await createClientService(ctx.extra.client) };
			},
			execute: (args) => {
				return requestStore.run(emptyRequestState(), () => {
					return executingService.run(serviceOf(args), () => execute(args));
				});
			},
			subscribe: (args) => {
				return requestStore.run(emptyRequestState(), () => {
					return executingService.run(serviceOf(args), () => subscribe(args));
				});
			}
		});
		bindPubSub();
		logger.info(`GraphQL Subscriptions started at ${getAddress(httpServer)}${this.endpoint}`);
	}
	bindEvents(client) {
		let connectionInitReceived = false;
		const closedHandler = this.gql.opened({
			protocol: client.protocol,
			send: (data) => new Promise((resolve, reject) => {
				client.send(data, (err) => err ? reject(err) : resolve());
			}),
			close: (code, reason) => client.close(code, reason),
			onMessage: (cb) => {
				client.on("parsed-message", async (message) => {
					try {
						if (getMessageType(message) === "connection_init" && this.authentication.mode !== "strict") {
							if (connectionInitReceived) {
								client.close(CloseCode.TooManyInitialisationRequests, "Too many initialisation requests");
								return;
							}
							const params = ConnectionParams.parse(message["payload"] ?? {});
							if (this.authentication.mode === "handshake") if (typeof params.access_token === "string") {
								const { accountability, expires_at } = await authenticateConnection({ access_token: params.access_token }, {
									ip: client.accountability?.ip ?? null,
									...pick(client.accountability, ["userAgent", "origin"])
								});
								client.accountability = accountability;
								client.expires_at = expires_at;
							} else {
								client.close(CloseCode.Forbidden, "Forbidden");
								return;
							}
							connectionInitReceived = true;
						} else if (this.authentication.mode === "handshake" && !client.accountability?.user) {
							client.close(CloseCode.Forbidden, "Forbidden");
							return;
						}
						await cb(JSON.stringify(message));
					} catch (error) {
						handleWebSocketError(client, error, MessageType.Error);
					}
				});
			}
		}, { client });
		client.once("close", (code, reason) => closedHandler(code, reason.toString()));
		if (this.authentication.mode === "strict" && !client.accountability?.user) client.close(CloseCode.Forbidden, "Forbidden");
	}
	setTokenExpireTimer(client) {
		if (client.auth_timer !== null) {
			clearTimeout(client.auth_timer);
			client.auth_timer = null;
		}
		if (this.authentication.mode !== "handshake") return;
		client.auth_timer = setTimeout(() => {
			if (!client.accountability?.user) client.close(CloseCode.Forbidden, "Forbidden");
		}, this.authentication.timeout);
	}
	async handleHandshakeUpgrade({ request, socket, head, accountabilityOverrides }) {
		this.server.handleUpgrade(request, socket, head, async (ws) => {
			const accountability = createDefaultAccountability(accountabilityOverrides);
			this.server.emit("connection", ws, {
				accountability,
				expires_at: null,
				upgradeRequest: request
			});
		});
	}
};

//#endregion
export { GraphQLSubscriptionController };