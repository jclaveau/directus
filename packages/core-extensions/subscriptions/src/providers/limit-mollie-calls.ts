import type { MollieClient } from '@mollie/api-client';
import { ServiceUnavailableError } from '@directus/errors';

/** Stripe's SDK default: both providers give up on a call alike. */
export const MOLLIE_CALL_TIMEOUT_MS = 80_000;

type PagedIterator = { next: () => Promise<unknown> };

/**
 * The Mollie client sets no timeout on its requests: each call, and each page
 * an iterator reads, fails as unavailable once `callTimeoutMs` passed. The
 * request itself is not aborted, only no longer waited for.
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
				const callResult: unknown = binderMethod.apply(
					binderTarget,
					callArguments,
				);

				if (callResult instanceof Promise) {
					return raceMollieTimeout(callResult, callTimeoutMs);
				}

				if (isPagedIterator(callResult)) {
					const readNextPage = callResult.next;

					// Every helper of the iterator (find, filter...) reads `next`.
					callResult.next = () => {
						return raceMollieTimeout(readNextPage(), callTimeoutMs);
					};
				}

				return callResult;
			};
		},
	});
}

function isPagedIterator(callResult: unknown): callResult is PagedIterator {
	return typeof callResult === 'object'
		&& callResult !== null
		&& Symbol.asyncIterator in callResult
		&& typeof (callResult as PagedIterator).next === 'function';
}

/** Also the in-page session's, which Mollie's client has no binder for. */
export async function raceMollieTimeout<T>(
	mollieCall: Promise<T>,
	callTimeoutMs: number,
): Promise<T> {
	let callTimer: NodeJS.Timeout | undefined;

	const timedOut = new Promise<never>((_resolve, reject) => {
		callTimer = setTimeout(() => {
			reject(new ServiceUnavailableError({
				service: 'mollie',
				reason: `No answer within ${JSON.stringify(callTimeoutMs)} ms`,
			}));
		}, callTimeoutMs);
	});

	try {
		return await Promise.race([mollieCall, timedOut]);
	}
	finally {
		clearTimeout(callTimer);
	}
}
