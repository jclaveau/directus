import { ForbiddenError, HitRateLimitError } from '@directus/errors';
import { oneLine } from '@directus/utils';
import { EventEmitter } from 'node:events';
import type { IncomingMessage, Server as HttpServer } from 'node:http';
import { performance } from 'node:perf_hooks';
import { afterEach, describe, expect, test, vi } from 'vitest';
import emitter from '../../emitter.js';
import { spendAuthBudget } from '../../middleware/rate-limiter-auth.js';
import {
	readRequestScopedCachePurges,
	recordScopedCachePurged,
} from '../../scoped-cache/purged-record.js';
import { authenticateConnection } from '../authenticate.js';
import { WebSocketController } from './rest.js';

vi.mock('../../bus/index.js', () => ({ useBus: () => ({ subscribe: vi.fn() }) }));
vi.mock('../../rate-limiter.js', () => ({ createRateLimiter: vi.fn() }));
vi.mock('../../utils/get-address.js', () => ({ getAddress: vi.fn() }));
vi.mock('./hooks.js', () => ({ registerWebSocketEvents: vi.fn() }));
vi.mock('../../services/index.js', () => ({}));
vi.mock('../../database/index.js', () => ({ default: vi.fn() }));

vi.mock('../../middleware/rate-limiter-auth.js', () => {
	return { spendAuthBudget: vi.fn() };
});

vi.mock('../authenticate.js', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../authenticate.js')>();

	return {
		...actual,
		authenticateConnection: vi.fn(actual.authenticateConnection),
	};
});

vi.mock('@directus/env', async (importOriginal) => {
	const { useEnv } = await importOriginal<typeof import('@directus/env')>();

	return {
		useEnv: () => {
			return {
				...useEnv(),
				QUERY_AUDIT_HEADER: 'X-Query-Audit',
				QUERY_AUDIT_LEVEL: 'counts',
				QUERY_AUDIT_HEADER_MAX_SIZE: '8kb',
				WEBSOCKETS_REST_CONN_LIMIT: 2,
			};
		},
	};
});

afterEach(() => {
	vi.restoreAllMocks();
});

test('caps its connections at WEBSOCKETS_REST_CONN_LIMIT', () => {
	// as: the controller only listens to the server's upgrade event
	expect(
		new WebSocketController(new EventEmitter() as unknown as HttpServer)
			.maxConnections,
	).toBe(2);
});

describe('a parsed message', () => {
	test('emits the websocket.message action once its filter passes', async () => {
		const emitAction = vi.spyOn(emitter, 'emitAction').mockResolvedValue();

		const send = vi.fn();
		const ws = Object.assign(new EventEmitter(), { send });

		new WebSocketController(
			new EventEmitter() as unknown as HttpServer,
		).server.emit('connection', ws, {
			accountability: null,
			expires_at: null,
		});

		await ws.listeners('parsed-message')[0]!({ type: 'items', uid: 1 });

		expect(emitAction).toHaveBeenLastCalledWith('websocket.message', {
			message: { type: 'items', uid: 1 },
			client: ws,
		});

		expect(send).not.toHaveBeenCalled();
	});

	test(oneLine`
		replies a server error and emits no action when its filter throws
	`, async () => {
		vi.spyOn(emitter, 'emitFilter').mockRejectedValue(new ForbiddenError());
		const emitAction = vi.spyOn(emitter, 'emitAction').mockResolvedValue();

		const send = vi.fn();
		const ws = Object.assign(new EventEmitter(), { send });

		new WebSocketController(
			new EventEmitter() as unknown as HttpServer,
		).server.emit('connection', ws, {
			accountability: null,
			expires_at: null,
		});

		await ws.listeners('parsed-message')[0]!({ type: 'items', uid: 1 });

		expect(send.mock.calls).toEqual([
			[
				'{"type":"server","status":"error","error":{"code":"FORBIDDEN",'
				+ '"message":"You don\'t have permission to access this."}}',
			],
		]);

		expect(emitAction.mock.calls).toEqual([
			['websocket.connect', { client: ws }],
		]);
	});

	test('carries its query audit in its reply', async () => {
		vi.spyOn(performance, 'now').mockReturnValue(0);

		const send = vi.fn();
		const ws = Object.assign(new EventEmitter(), { send });

		new WebSocketController(
			new EventEmitter() as unknown as HttpServer,
		).server.emit('connection', ws, {
			accountability: null,
			expires_at: null,
		});

		vi.spyOn(emitter, 'emitAction').mockImplementation(async () => {
			ws.send('{"type":"items","data":[],"uid":1}');
		});

		await ws.listeners('parsed-message')[0]!({ type: 'items', uid: 1 });

		expect(send.mock.calls).toEqual([
			[
				'{"type":"items","data":[],"uid":1,"query_audit":'
				+ '{"ms":0,"db":0,"wait":0,"maxPoolConnections":0,'
				+ '"statements":[]}}',
			],
		]);
	});

	test('names what its handlers purged, as a request does', async () => {
		const send = vi.fn();
		const ws = Object.assign(new EventEmitter(), { send });

		new WebSocketController(
			new EventEmitter() as unknown as HttpServer,
		).server.emit('connection', ws, {
			accountability: null,
			expires_at: null,
		});

		const readings: unknown[] = [];

		vi.spyOn(emitter, 'emitFilter').mockImplementation(async (_event, message) => {
			recordScopedCachePurged([{ collection: 'articles' }]);
			readings.push(await readRequestScopedCachePurges());
			return message;
		});

		vi.spyOn(emitter, 'emitAction').mockResolvedValue();

		await ws.listeners('parsed-message')[0]!({ type: 'items', uid: 1 });
		await ws.listeners('parsed-message')[0]!({ type: 'items', uid: 2 });

		expect(readings).toEqual([
			[{ collection: 'articles' }],
			[{ collection: 'articles' }],
		]);

		expect(send).not.toHaveBeenCalled();
	});
});

describe('a socket email and password auth past the auth budget (1 A)', () => {
	const budgetExceededFrame = '{"type":"auth","status":"error","error":'
		+ '{"code":"REQUESTS_EXCEEDED",'
		+ '"message":"Too many requests, retry after 45s."}}';

	test('answers REQUESTS_EXCEEDED and keeps a public socket open', async () => {
		vi.spyOn(emitter, 'emitAction').mockResolvedValue();

		vi.mocked(spendAuthBudget).mockClear();

		vi.mocked(spendAuthBudget).mockRejectedValueOnce(new HitRateLimitError({
			limit: 1,
			reset: new Date(Date.now() + 45_000),
		}));

		const controller = new WebSocketController(
			new EventEmitter() as unknown as HttpServer,
		);

		controller.authentication = { mode: 'public', timeout: 10_000 };
		const upgradeRequest = { headers: {} } as IncomingMessage;
		const send = vi.fn();
		const close = vi.fn();
		const ws = Object.assign(new EventEmitter(), { send, close });

		controller.server.emit('connection', ws, {
			accountability: null,
			expires_at: null,
			upgradeRequest,
		});

		await ws.listeners('message')[0]!(Buffer.from(
			'{"type":"auth","email":"ann@example.com","password":"guess-2"}',
		));

		expect(vi.mocked(spendAuthBudget).mock.calls).toStrictEqual([
			[upgradeRequest],
		]);

		expect(send.mock.calls).toStrictEqual([[budgetExceededFrame]]);
		expect(close).not.toHaveBeenCalled();
	});

	test('answers REQUESTS_EXCEEDED to a handshake, then closes it', async () => {
		vi.mocked(spendAuthBudget).mockClear();

		vi.mocked(spendAuthBudget).mockRejectedValueOnce(new HitRateLimitError({
			limit: 1,
			reset: new Date(Date.now() + 45_000),
		}));

		const controller = new WebSocketController(
			new EventEmitter() as unknown as HttpServer,
		);

		controller.authentication = { mode: 'handshake', timeout: 10_000 };
		const upgradeRequest = { headers: {} } as IncomingMessage;
		const send = vi.fn();
		const close = vi.fn();

		const ws = Object.assign(new EventEmitter(), {
			send,
			close,
			_socket: { prependListener: vi.fn() },
		});

		controller.server.handleUpgrade = vi.fn((request, _socket, _head, done) => {
			done(ws as any, request);
		}) as any;

		await (controller as any).handleHandshakeUpgrade({
			request: upgradeRequest,
			socket: {},
			head: Buffer.alloc(0),
			accountabilityOverrides: {},
		});

		ws.emit('message', Buffer.from(
			'{"type":"auth","email":"ann@example.com","password":"guess-2"}',
		));

		await vi.waitFor(() => expect(close).toHaveBeenCalled());

		expect(vi.mocked(spendAuthBudget).mock.calls).toStrictEqual([
			[upgradeRequest],
		]);

		expect(send.mock.calls).toStrictEqual([[budgetExceededFrame]]);
	});
});

describe('an upgraded connection keeps its upgrade request', () => {
	test('on a public socket', async () => {
		const controller = new WebSocketController(
			new EventEmitter() as unknown as HttpServer,
		);

		controller.authentication = { mode: 'public', timeout: 10_000 };
		const ws = { _socket: { prependListener: vi.fn() }, on: vi.fn() };

		const upgradeRequest = {
			url: '/websocket',
			headers: {},
			socket: { remoteAddress: '10.0.0.7' },
		} as unknown as IncomingMessage;

		controller.server.handleUpgrade = vi.fn((request, _socket, _head, done) => {
			done(ws as any, request);
		}) as any;

		const emit = vi.spyOn(controller.server, 'emit').mockReturnValue(true);
		await (controller as any).handleUpgrade(upgradeRequest, {}, Buffer.alloc(0));

		expect(emit).toHaveBeenCalledWith('connection', ws, {
			accountability: expect.objectContaining({ ip: '10.0.0.7' }),
			expires_at: null,
			upgradeRequest,
		});
	});

	test('on a socket upgraded with its token', async () => {
		vi.mocked(authenticateConnection).mockResolvedValueOnce({
			accountability: { user: 'ann' } as any,
			expires_at: null,
		});

		const controller = new WebSocketController(
			new EventEmitter() as unknown as HttpServer,
		);

		controller.authentication = { mode: 'strict', timeout: 10_000 };
		const ws = { _socket: { prependListener: vi.fn() }, on: vi.fn() };

		const upgradeRequest = {
			url: '/websocket?access_token=ann-token',
			headers: {},
			socket: { remoteAddress: '10.0.0.7' },
		} as unknown as IncomingMessage;

		controller.server.handleUpgrade = vi.fn((request, _socket, _head, done) => {
			done(ws as any, request);
		}) as any;

		const emit = vi.spyOn(controller.server, 'emit').mockReturnValue(true);
		await (controller as any).handleUpgrade(upgradeRequest, {}, Buffer.alloc(0));

		expect(emit).toHaveBeenCalledWith('connection', ws, {
			accountability: { user: 'ann' },
			expires_at: null,
			upgradeRequest,
		});
	});
});
