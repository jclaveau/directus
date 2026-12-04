import type { BillingInterval } from './types.js';

/** `intervalTimes` intervals on: negative ones go back. */
export function addBillingInterval(
	startDate: Date,
	{ months, days }: BillingInterval,
	intervalTimes: number,
): Date {
	const endDate = new Date(startDate);

	if (months !== 0) {
		endDate.setUTCMonth(endDate.getUTCMonth() + months * intervalTimes);

		// Jan 31 rolled over to March: a paid month ends on the last day of Feb.
		if (endDate.getUTCDate() !== startDate.getUTCDate()) {
			endDate.setUTCDate(0);
		}
	}

	endDate.setUTCDate(endDate.getUTCDate() + days * intervalTimes);

	return endDate;
}
