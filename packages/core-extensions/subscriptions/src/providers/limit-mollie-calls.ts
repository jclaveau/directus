import type { MollieClient } from '@mollie/api-client';
import { ProviderUnavailableError } from '../errors.js';

/** Stripe's SDK default: both providers give up on a call alike. */
export const MOLLIE_CALL_TIMEOUT_MS = 80_000;

type PagedIterator = { next: () => Promise<unknown> };

/**
 * The Mollie client sets no timeout on its requests: each call, and each call
 * on an iterator, fails as unavailable once `callTimeoutMs` passed. The
 * request itself is not aborted, only no longer waited for: client 4.6.0
 * takes no abort signal, its requests going through its own node-fetch.
 */
export function limitMollieCalls(
	mollieClient: MollieClient,
	callTimeoutMs: number,
): MollieClient {
	return new Proxy(mollieClient, {
		get(clientTarget, binderName, clientReceiver) {
			const mollieBinder: unknown = Reflect.get(
				clientTarget,
				binderName,
				clientReceiver,
			);

			if (typeof mollieBinder !== 'object' || mollieBinder === null) {
				return mollieBinder;
			}

			return limitBinderCalls(mollieBinder, callTimeoutMs);
		},
	});
}

function limitBinderCalls(mollieBinder: object, callTimeoutMs: number) {
	return new Proxy(mollieBinder, {
		get(binderTarget, methodName, binderReceiver) {
			const binderMethod: unknown = Reflect.get(
				binderTarget,
				methodName,
				binderReceiver,
			);

			if (typeof binderMethod !== 'function') {
				return binderMethod;
			}

			return (...callArguments: unknown[]) => {
				return limitCallResult(
					binderMethod.apply(binderTarget, callArguments),
					callTimeoutMs,
				);
			};
		},
	});
}

function limitCallResult(callResult: unknown, callTimeoutMs: number) {
	if (callResult instanceof Promise) {
		return raceMollieTimeout(callResult, callTimeoutMs);
	}

	if (isPagedIterator(callResult)) {
		return limitIteratorCalls(callResult, callTimeoutMs);
	}

	return callResult;
}

/**
 * Mollie's iterator reads `this` in `next`, and its helpers (find, filter...)
 * read pages through an inner iterator, never through this `next`: each method
 * is limited, a search such as find as one call.
 */
function limitIteratorCalls(
	pagedIterator: PagedIterator,
	callTimeoutMs: number,
): PagedIterator {
	const limitedIterator: PagedIterator = new Proxy(pagedIterator, {
		get(iteratorTarget, methodName) {
			if (methodName === Symbol.asyncIterator) {
				return () => limitedIterator;
			}

			const iteratorMethod: unknown = Reflect.get(iteratorTarget, methodName);

			if (typeof iteratorMethod !== 'function') {
				return iteratorMethod;
			}

			return (...callArguments: unknown[]) => {
				return limitCallResult(
					iteratorMethod.apply(iteratorTarget, callArguments),
					callTimeoutMs,
				);
			};
		},
	});

	return limitedIterator;
}

function isPagedIterator(callResult: unknown): callResult is PagedIterator {
	return typeof callResult === 'object'
		&& callResult !== null
		&& Symbol.asyncIterator in callResult
		&& typeof (callResult as PagedIterator).next === 'function';
}

export async function raceMollieTimeout<T>(
	mollieCall: Promise<T>,
	callTimeoutMs: number,
): Promise<T> {
	let callTimer: NodeJS.Timeout | undefined;

	const timeoutRejection = new Promise<never>((_resolve, reject) => {
		callTimer = setTimeout(() => {
			reject(new ProviderUnavailableError({
				provider: 'mollie',
				reason: `No answer within ${JSON.stringify(callTimeoutMs)} ms`,
			}));
		}, callTimeoutMs);
	});

	try {
		return await Promise.race([mollieCall, timeoutRejection]);
	}
	finally {
		clearTimeout(callTimer);
	}
}
