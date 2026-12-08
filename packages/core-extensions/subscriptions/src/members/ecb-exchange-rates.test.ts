import http, { createServer } from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
	convertCreditCents,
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

	test('refuses a dated page holding no currency rate', () => {
		expect(() => {
			parseEcbRates('<Cube time=\'2026-12-04\'><Cube rate=\'1\' currency=\'USD\'/>');
		}).toThrow(new Error('The ECB rates of "2026-12-04" hold no currency rate:'
			+ ' "<Cube time=\'2026-12-04\'><Cube rate=\'1\' currency=\'USD\'/>"'));
	});
});

describe('convertCreditCents', () => {
	test.each([
		[
			'USD',
			'EUR',
			7,
			{
				convertedCents: 5,
				exchangeRate: { sourceEurRate: 1.25, soldEurRate: 1 },
			},
		],
		[
			'EUR',
			'USD',
			1000,
			{
				convertedCents: 1250,
				exchangeRate: { sourceEurRate: 1, soldEurRate: 1.25 },
			},
		],
		[
			'GBP',
			'USD',
			1000,
			{
				convertedCents: 1562,
				exchangeRate: { sourceEurRate: 0.8, soldEurRate: 1.25 },
			},
		],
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

	test('converts a product landing on a whole cent to that cent', () => {
		expect(convertCreditCents({
			sourceCents: 22,
			sourceCurrency: 'GBP',
			soldCurrency: 'USD',
			ecbRates: {
				rateDate: '2026-12-04',
				eurRates: { EUR: 1, USD: 1.25, GBP: 1.1 },
			},
		})).toEqual({
			convertedCents: 25,
			exchangeRate: { sourceEurRate: 1.1, soldEurRate: 1.25 },
		});
	});

	test('floors a product just under a cent to no cent', () => {
		expect(convertCreditCents({
			sourceCents: 100,
			sourceCurrency: 'IDR',
			soldCurrency: 'JPY',
			ecbRates: {
				rateDate: '2026-12-04',
				eurRates: { EUR: 1, IDR: 20000, JPY: 199.99999 },
			},
		})).toEqual({
			convertedCents: 0,
			exchangeRate: { sourceEurRate: 20000, soldEurRate: 199.99999 },
		});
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

	test('gives up on an answer still trickling in after 5 s', async () => {
		const ratesServer = createServer((_ratesRequest, ratesResponse) => {
			ratesResponse.writeHead(200);

			const trickleTimer = setInterval(() => {
				ratesResponse.write('<');
			}, 1000);

			const endTimer = setTimeout(() => {
				ratesResponse.end();
			}, 8000);

			ratesResponse.on('close', () => {
				clearInterval(trickleTimer);
				clearTimeout(endTimer);
			});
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

		await expect(fetchEcbRatesXml()).rejects.toThrow(
			new Error('The ECB did not answer within 5000 ms'),
		);

		ratesServer.closeAllConnections();

		await new Promise((resolveClose) => {
			ratesServer.close(resolveClose);
		});
	}, 15_000);
});
