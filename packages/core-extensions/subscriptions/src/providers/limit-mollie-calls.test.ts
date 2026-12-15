import type { MollieClient } from '@mollie/api-client';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { ProviderUnavailableError } from '../errors.js';
import { limitMollieCalls, raceMollieTimeout } from './limit-mollie-calls.js';

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
});

describe('limitMollieCalls', () => {
	test('answers a call Mollie answers in time', async () => {
		const limitedClient = limitMollieCalls({
			payments: { get: () => Promise.resolve({ id: 'tr_1' }) },
		} as unknown as MollieClient, 80_000);

		await expect(limitedClient.payments.get('tr_1'))
			.resolves.toEqual({ id: 'tr_1' });
	});

	test('fails a call Mollie leaves unanswered 80 s', async () => {
		const limitedClient = limitMollieCalls({
			customers: { create: () => new Promise(() => {}) },
		} as unknown as MollieClient, 80_000);

		const customerCreate = limitedClient.customers.create({ email: 'a@b.c' });

		vi.advanceTimersByTime(80_000);

		await expect(customerCreate).rejects.toThrow(new ProviderUnavailableError({
			provider: 'mollie',
			reason: 'No answer within 80000 ms',
		}));
	});

	test('fails an iterator\'s page Mollie leaves unanswered', async () => {
		const limitedClient = limitMollieCalls({
			customerPayments: {
				iterate: () => {
					return {
						next: () => new Promise(() => {}),
						[Symbol.asyncIterator]() {
							return this;
						},
					};
				},
			},
		} as unknown as MollieClient, 80_000);

		const firstPage = limitedClient.customerPayments
			.iterate({ customerId: 'cst_1' })
			.next();

		vi.advanceTimersByTime(80_000);

		await expect(firstPage).rejects.toThrow(new ProviderUnavailableError({
			provider: 'mollie',
			reason: 'No answer within 80000 ms',
		}));
	});

	test('reads the pages of an iterator whose next reads this', async () => {
		class ThisReadingIterator {
			upstreamPages = [{ id: 'tr_1' }, { id: 'tr_2' }];

			[Symbol.asyncIterator]() {
				return this;
			}

			next() {
				const upstreamPage = this.upstreamPages.shift();

				return Promise.resolve(upstreamPage === undefined
					? { done: true, value: undefined }
					: { done: false, value: upstreamPage });
			}
		}

		const limitedClient = limitMollieCalls({
			customerPayments: { iterate: () => new ThisReadingIterator() },
		} as unknown as MollieClient, 80_000);

		const readPayments: unknown[] = [];

		for await (const molliePayment of limitedClient.customerPayments
			.iterate({ customerId: 'cst_1' })) {
			readPayments.push(molliePayment);
		}

		expect(readPayments).toEqual([{ id: 'tr_1' }, { id: 'tr_2' }]);
	});

	test('fails an iterator\'s find Mollie leaves unanswered', async () => {
		const limitedClient = limitMollieCalls({
			customerPayments: {
				iterate: () => {
					return {
						next: () => Promise.resolve({ done: true, value: undefined }),
						find: () => new Promise(() => {}),
						[Symbol.asyncIterator]() {
							return this;
						},
					};
				},
			},
		} as unknown as MollieClient, 80_000);

		const paidPayment = limitedClient.customerPayments
			.iterate({ customerId: 'cst_1' })
			.find((molliePayment) => molliePayment.status === 'paid');

		vi.advanceTimersByTime(80_000);

		await expect(paidPayment).rejects.toThrow(new ProviderUnavailableError({
			provider: 'mollie',
			reason: 'No answer within 80000 ms',
		}));
	});

	test('leaves a value that is no binder as is', () => {
		const limitedClient = limitMollieCalls(
			{ apiVersion: 'v2' } as unknown as MollieClient,
			80_000,
		);

		expect((limitedClient as unknown as { apiVersion: string }).apiVersion)
			.toBe('v2');
	});
});

describe('raceMollieTimeout', () => {
	test('answers what the call answers before the timeout', async () => {
		await expect(raceMollieTimeout(Promise.resolve('cs_1'), 80_000))
			.resolves.toBe('cs_1');
	});
});
