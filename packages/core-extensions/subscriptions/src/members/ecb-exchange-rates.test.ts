import http, { createServer } from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
	convertCreditCents,
	createEcbRatesReader,
	fetchEcbRatesXml,
	parseEcbRates,
} from './ecb-exchange-rates.js';

afterEach(() => {
	vi.restoreAllMocks();
});

describe('parseEcbRates', () => {
	test('reads the day and what 1 EUR buys in each currency', () => {
		expect(parseEcbRates([
			'<?xml version="1.0" encoding="UTF-8"?>',
			'<gesmes:Envelope><Cube><Cube time=\'2026-12-04\'>',
			'<Cube currency=\'USD\' rate=\'1.0543\'/>',
			'<Cube currency=\'GBP\' rate=\'0.8312\'/>',
			'</Cube></Cube></gesmes:Envelope>',
		].join('\n'))).toEqual({
			rateDate: '2026-12-04',
			eurRates: { EUR: 1, USD: 1.0543, GBP: 0.8312 },
		});
	});

	test('refuses a page holding no dated rate', () => {
		expect(() => parseEcbRates('<html>Maintenance</html>')).toThrow(
			new Error('The ECB rates hold no dated rate: "<html>Maintenance</html>"'),
		);
	});
});

describe('convertCreditCents', () => {
	test.each([
		['USD', 'EUR', 7, { convertedCents: 5, exchangeRate: 0.8 }],
		['EUR', 'USD', 1000, { convertedCents: 1250, exchangeRate: 1.25 }],
		['GBP', 'USD', 1000, { convertedCents: 1562, exchangeRate: 1.5625 }],
	])('converts %j to %j, %j cents, floored to the cent', (
		sourceCurrency,
		soldCurrency,
		sourceCents,
		convertedCredit,
	) => {
		expect(convertCreditCents({
			sourceCents,
			sourceCurrency,
			soldCurrency,
			ecbRates: {
				rateDate: '2026-12-04',
				eurRates: { EUR: 1, USD: 1.25, GBP: 0.8 },
			},
		})).toEqual(convertedCredit);
	});

	test('refuses a currency the ECB does not list', () => {
		expect(() => {
			convertCreditCents({
				sourceCents: 7,
				sourceCurrency: 'XTS',
				soldCurrency: 'EUR',
				ecbRates: { rateDate: '2026-12-04', eurRates: { EUR: 1 } },
			});
		}).toThrow(new Error('The ECB lists no rate for "XTS"'));
	});
});

describe('createEcbRatesReader', () => {
	test('reads the ECB once a day', async () => {
		const fetchRatesXml = vi.fn().mockResolvedValue(
			'<Cube time=\'2026-12-04\'><Cube currency=\'USD\' rate=\'1.25\'/>',
		);

		const readEcbRates = createEcbRatesReader(fetchRatesXml);

		await readEcbRates(new Date('2026-12-04T08:00:00Z'));
		await readEcbRates(new Date('2026-12-04T20:00:00Z'));

		await expect(readEcbRates(new Date('2026-12-05T08:00:00Z')))
			.resolves.toEqual({
				rateDate: '2026-12-04',
				eurRates: { EUR: 1, USD: 1.25 },
			});

		expect(fetchRatesXml).toHaveBeenCalledTimes(2);
	});

	test('reads the ECB again after a failed read', async () => {
		const readEcbRates = createEcbRatesReader(vi.fn()
			.mockRejectedValueOnce(new Error('socket hang up'))
			.mockResolvedValue(
				'<Cube time=\'2026-12-04\'><Cube currency=\'USD\' rate=\'1.25\'/>',
			));

		await expect(readEcbRates(new Date('2026-12-04T08:00:00Z')))
			.rejects.toThrow(new Error('socket hang up'));

		await expect(readEcbRates(new Date('2026-12-04T09:00:00Z')))
			.resolves.toEqual({
				rateDate: '2026-12-04',
				eurRates: { EUR: 1, USD: 1.25 },
			});
	});
});

describe('fetchEcbRatesXml', () => {
	test.each([
		[200, { resolves: '<Cube time=\'2026-12-04\'/>' }],
		[
			503,
			{
				rejects: 'The ECB answered 503 on'
					+ ' "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml"',
			},
		],
	])('answers what the ECB answered %j', async (statusCode, fetchOutcome) => {
		const ratesServer = createServer((ratesRequest, ratesResponse) => {
			ratesResponse.writeHead(statusCode);

			ratesResponse.end(`${ratesRequest.method} ${ratesRequest.url}`
				=== 'GET /stats/eurofxref/eurofxref-daily.xml'
				? '<Cube time=\'2026-12-04\'/>'
				: 'unexpected request');
		});

		await new Promise<void>((resolveListen) => {
			ratesServer.listen(0, '127.0.0.1', resolveListen);
		});

		const serverPort = (ratesServer.address() as AddressInfo).port;

		vi.spyOn(https, 'request').mockImplementation(((
			requestOptions: http.RequestOptions,
			responseCallback: (response: http.IncomingMessage) => void,
		) => {
			return http.request({
				...requestOptions,
				protocol: 'http:',
				hostname: '127.0.0.1',
				port: serverPort,
			}, responseCallback);
		}) as typeof https.request);

		const fetchedXml = fetchEcbRatesXml();

		if ('resolves' in fetchOutcome) {
			await expect(fetchedXml).resolves.toBe(fetchOutcome.resolves);
		}
		else {
			await expect(fetchedXml).rejects.toThrow(new Error(fetchOutcome.rejects));
		}

		await new Promise((resolveClose) => {
			ratesServer.close(resolveClose);
		});
	});
});
