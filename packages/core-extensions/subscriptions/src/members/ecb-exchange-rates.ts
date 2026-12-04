import https from 'node:https';

/** What 1 EUR buys in each currency on the ECB's rate day, EUR included. */
export type EcbRates = { rateDate: string; eurRates: Record<string, number> };

export type EcbRatesReader = (readAt: Date) => Promise<EcbRates>;

const ECB_RATES_HOST = 'www.ecb.europa.eu';
const ECB_RATES_PATH = '/stats/eurofxref/eurofxref-daily.xml';
const ECB_READ_TIMEOUT_MS = 5000;

export function parseEcbRates(ratesXml: string): EcbRates {
	const rateDate = /<Cube\s+time=['"](\d{4}-\d{2}-\d{2})['"]/.exec(ratesXml)?.[1];

	if (rateDate === undefined) {
		throw new Error(`The ECB rates hold no dated rate: ${
			JSON.stringify(ratesXml.slice(0, 200))
		}`);
	}

	const eurRates: Record<string, number> = { EUR: 1 };
	const ratePattern = /<Cube\s+currency=['"]([A-Z]{3})['"]\s+rate=['"]([^'"]+)['"]/g;

	for (const [, rateCurrency, rateText] of ratesXml.matchAll(ratePattern)) {
		const eurRate = Number(rateText);

		if (!Number.isFinite(eurRate) || eurRate <= 0) {
			throw new Error(`The ECB rate of ${JSON.stringify(rateCurrency)}`
				+ ` is no positive number: ${JSON.stringify(rateText)}`);
		}

		eurRates[rateCurrency!] = eurRate;
	}

	return { rateDate, eurRates };
}

/**
 * A credit taken from a plan sold in another currency, through EUR, floored
 * to the cent so the payer is never credited more than they paid.
 */
export function convertCreditCents(creditTerms: {
	sourceCents: number;
	sourceCurrency: string;
	soldCurrency: string;
	ecbRates: EcbRates;
}): { convertedCents: number; exchangeRate: number } {
	const { sourceCents, sourceCurrency, soldCurrency, ecbRates } = creditTerms;
	const sourceRate = readEurRate(ecbRates, sourceCurrency);
	const soldRate = readEurRate(ecbRates, soldCurrency);
	const exchangeRate = soldRate / sourceRate;

	return {
		// 22 * (1.25 / 1.1) = 24.999999999999996: the epsilon keeps a product that
		// lands on a whole cent from flooring a cent off it.
		convertedCents: Math.floor(sourceCents * exchangeRate + 1e-6),
		exchangeRate,
	};
}

function readEurRate(ecbRates: EcbRates, rateCurrency: string): number {
	const eurRate = ecbRates.eurRates[rateCurrency.toUpperCase()];

	if (eurRate === undefined) {
		throw new Error(`The ECB lists no rate for ${JSON.stringify(rateCurrency)}`);
	}

	return eurRate;
}

/** Reads the ECB once a UTC day; a failed read is tried again next time. */
export function createEcbRatesReader(
	fetchRatesXml: () => Promise<string>,
): EcbRatesReader {
	const ratesByDay = new Map<string, EcbRates>();

	return async (readAt) => {
		const readDay = readAt.toISOString().slice(0, 10);
		const cachedRates = ratesByDay.get(readDay);

		if (cachedRates !== undefined) {
			return cachedRates;
		}

		const ecbRates = parseEcbRates(await fetchRatesXml());

		ratesByDay.clear();
		ratesByDay.set(readDay, ecbRates);

		return ecbRates;
	};
}

// `https.request` with an options object, so the blackbox can reroute the host
// to its fake providers.
export function fetchEcbRatesXml(): Promise<string> {
	return new Promise((resolveXml, rejectXml) => {
		const ratesRequest = https.request({
			hostname: ECB_RATES_HOST,
			path: ECB_RATES_PATH,
			method: 'GET',
			timeout: ECB_READ_TIMEOUT_MS,
		}, (ratesResponse) => {
			const responseChunks: Buffer[] = [];

			ratesResponse.on('data', (responseChunk: Buffer) => {
				responseChunks.push(responseChunk);
			});

			ratesResponse.on('error', rejectXml);

			ratesResponse.on('end', () => {
				if (ratesResponse.statusCode !== 200) {
					rejectXml(new Error(`The ECB answered ${
						JSON.stringify(ratesResponse.statusCode)
					} on`
						+ ` ${JSON.stringify(`https://${ECB_RATES_HOST}${ECB_RATES_PATH}`)}`));

					return;
				}

				resolveXml(Buffer.concat(responseChunks).toString('utf8'));
			});
		});

		ratesRequest.on('timeout', () => {
			ratesRequest.destroy(new Error(`The ECB did not answer within ${
				JSON.stringify(ECB_READ_TIMEOUT_MS)
			} ms`));
		});

		ratesRequest.on('error', rejectXml);
		ratesRequest.end();
	});
}

export const readEcbDailyRates: EcbRatesReader = createEcbRatesReader(
	fetchEcbRatesXml,
);
