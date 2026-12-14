import { describe, expect, test } from 'vitest';
import {
	clickPricePlan,
	composeActivationSteps,
	composeProviderLabel,
	isActivationClosable,
	isActivationFinished,
	readConfirmProgress,
	readMineProgress,
	readOtherProvider,
	readPaidCheckout,
	readTriedProgress,
	composeAmountUnit,
	composePriceButtonLabel,
	composeInvoiceLine,
	composePlanLine,
	composeSeatLine,
	composeSubscriptionLines,
	formatInterval,
	isLiveSubscription,
	composePickLine,
	composePreviewLines,
	isUnlockedPlan,
	filterPeriodPlans,
	groupPlanCards,
	hasNoRenewingSubscription,
	normalizeCustomAmount,
	pickAmountPlan,
	pickChosenPlan,
	readAmountCents,
	readBillingPeriod,
	readCardFeatures,
	readPeriodSliderEnd,
	readPlanFeatures,
	readMarkLeft,
	readPriceMarks,
	readSliderEndAmount,
} from './compose-module-lines.js';

describe('formatInterval', () => {
	test.each([
		['{"months":1}', 'month'],
		['{"months":12}', 'year'],
		['{"months":3}', '3 months'],
		['{"days":1}', 'day'],
		['{"days":14}', '14 days'],
		['{"months":1,"days":2}', '1 months 2 days'],
	])('reads %s as %s', (planInterval, intervalText) => {
		expect(formatInterval(planInterval)).toBe(intervalText);
	});

	test('reads an interval the API already parsed', () => {
		expect(formatInterval({ months: 12 })).toBe('year');
	});
});

describe('composePlanLine', () => {
	test('shows a plan at its price, a decimal the database sent as a number', () => {
		expect(composePlanLine({
			code: 'yearly',
			name: 'Yearly',
			amount: 100,
			currency: 'EUR',
			interval: '{"months":12}',
			beneficiaries_max: 1,
		})).toBe('Yearly 100.00 EUR / year · 1 seat');
	});

	test('shows the seats a plan sells', () => {
		expect(composePlanLine({
			code: 'team',
			name: 'Team',
			amount: '25.00',
			currency: 'EUR',
			interval: '{"months":1}',
			beneficiaries_max: 3,
		})).toBe('Team 25.00 EUR / month · 3 seats');
	});

	test('leaves the seats out when the column is hidden', () => {
		expect(composePlanLine({
			code: 'team',
			name: 'Team',
			amount: '25.00',
			currency: 'EUR',
			interval: '{"months":1}',
			beneficiaries_max: null,
		})).toBe('Team 25.00 EUR / month');
	});
});

describe('normalizeCustomAmount', () => {
	test.each([
		['12', '12.00'],
		['12.5', '12.50'],
		['12,5', '12.50'],
		['12.', '12.00'],
		['14.90', '14.90'],
		[' 30 ', '30.00'],
		['12.505', '12.505'],
		['1,000.00', '1,000.00'],
		['-5', '-5'],
		['twelve', 'twelve'],
	])('sends %j as %j', (amountText, checkoutAmount) => {
		expect(normalizeCustomAmount(amountText)).toBe(checkoutAmount);
	});
});

describe('composeSeatLine', () => {
	test.each([
		[1, 1, 'Beneficiaries: 1 of 1 seat'],
		[2, 3, 'Beneficiaries: 2 of 3 seats'],
		[4, null, 'Beneficiaries: 4'],
	])('counts %s of %s', (seatCount, seatMax, seatLine) => {
		expect(composeSeatLine(seatCount, seatMax)).toBe(seatLine);
	});
});

describe('isLiveSubscription', () => {
	test.each([
		['pending', null, false, true],
		['active', null, false, true],
		['active', '2026-12-23T10:00:00.000Z', true, true],
		['past_due', null, false, true],
		['canceled', null, false, false],
		['canceled', '2026-12-23T10:00:00.000Z', false, false],
		['canceled', '2026-12-23T10:00:00.000Z', true, true],
		['canceled', '2026-11-22T10:00:00.000Z', true, false],
		['canceled', null, true, false],
		['expired', null, false, false],
	])(
		'takes a %s subscription paid until %s, cancel at period end %s, as live: %s',
		(subscriptionStatus, periodEnd, isCancelAtPeriodEnd, isLive) => {
			expect(isLiveSubscription(
				{
					id: 1,
					plan: { code: 'basic', name: 'Basic' },
					provider: 'mollie',
					status: subscriptionStatus,
					current_period_end: periodEnd,
					cancel_at_period_end: isCancelAtPeriodEnd,
					roles: ['beneficiary'],
				},
				new Date('2026-11-23T10:00:00.000Z'),
			)).toBe(isLive);
		},
	);
});

describe('composeSubscriptionLines', () => {
	test('shows a manager its price, renewal and seats', () => {
		expect(composeSubscriptionLines(
			{
				id: 7,
				plan: { code: 'team', name: 'Team' },
				provider: 'stripe',
				status: 'active',
				current_period_end: '2099-02-01T00:00:00.000Z',
				cancel_at_period_end: false,
				roles: ['manager', 'beneficiary'],
				amount: '30.00',
				currency: 'EUR',
				beneficiaries: ['tester@example.com'],
			},
			{
				code: 'team',
				name: 'Team',
				amount: '25.00',
				currency: 'EUR',
				interval: '{"months":1}',
				beneficiaries_max: 3,
			},
		)).toEqual([
			'#7 Team · active',
			'30.00 EUR / month',
			'Renews on 2099-02-01',
			'Beneficiaries: 1 of 3 seats',
		]);
	});

	test('says when a subscription cancelled at period end ends', () => {
		expect(composeSubscriptionLines(
			{
				id: 8,
				plan: { code: 'basic', name: 'Basic' },
				provider: 'stripe',
				status: 'active',
				current_period_end: '2099-02-01T00:00:00.000Z',
				cancel_at_period_end: true,
				roles: ['manager', 'beneficiary'],
				amount: '10.00',
				currency: 'EUR',
				beneficiaries: ['tester@example.com'],
			},
			{
				code: 'basic',
				name: 'Basic',
				amount: '10.00',
				currency: 'EUR',
				interval: '{"months":1}',
				beneficiaries_max: 1,
			},
		)).toEqual([
			'#8 Basic · active',
			'10.00 EUR / month',
			'Ends on 2099-02-01',
			'Beneficiaries: 1 of 1 seat',
		]);
	});

	test('shows a beneficiary neither the price nor the seats', () => {
		expect(composeSubscriptionLines(
			{
				id: 9,
				plan: { code: 'team', name: 'Team' },
				provider: 'mollie',
				status: 'active',
				current_period_end: '2099-02-01T00:00:00.000Z',
				cancel_at_period_end: false,
				roles: ['beneficiary'],
			},
			{
				code: 'team',
				name: 'Team',
				amount: '25.00',
				currency: 'EUR',
				interval: '{"months":1}',
				beneficiaries_max: 3,
			},
		)).toEqual(['#9 Team · active', 'Renews on 2099-02-01']);
	});

	test('shows a pending checkout without a period end', () => {
		expect(composeSubscriptionLines(
			{
				id: 10,
				plan: { code: 'basic', name: 'Basic' },
				provider: 'mollie',
				status: 'pending',
				current_period_end: null,
				cancel_at_period_end: false,
				roles: ['manager', 'beneficiary'],
				amount: '10.00',
				currency: 'EUR',
				beneficiaries: ['tester@example.com'],
			},
			undefined,
		)).toEqual(['#10 Basic · pending', 'Beneficiaries: 1']);
	});
});

describe('composeInvoiceLine', () => {
	test.each([
		['paid', '25.00', '2026-11-23 · 25.00 EUR · paid'],
		['open', '9.9', '2026-11-23 · 9.90 EUR · open'],
	])('shows a %s invoice of %s', (invoiceStatus, invoiceAmount, invoiceLine) => {
		expect(composeInvoiceLine({
			provider: 'stripe',
			provider_reference: 'in_1',
			status: invoiceStatus,
			amount: invoiceAmount,
			currency: 'EUR',
			date_issued: '2026-11-23T10:00:00.000Z',
			date_paid: null,
			hosted_url: null,
			pdf_url: null,
		})).toBe(invoiceLine);
	});
});

describe('readAmountCents', () => {
	test.each([
		['30', 3000],
		['30.5', 3050],
		['30,05', 3005],
		['80', 8000],
		['', null],
		['-5', null],
		['12.505', null],
		['thirty', null],
	])('reads %j as %j', (amountText, amountCents) => {
		expect(readAmountCents(amountText)).toBe(amountCents);
	});
});

describe('readSliderEndAmount', () => {
	test('ends at the top price plus 20 %, up to the next ten', () => {
		expect(readSliderEndAmount([
			{
				code: 'basic',
				name: 'Basic',
				amount: '10.00',
				currency: 'EUR',
				interval: '{"months":1}',
				beneficiaries_max: 1,
			},
			{
				code: 'team',
				name: 'Team',
				amount: 50,
				currency: 'EUR',
				interval: '{"months":1}',
				beneficiaries_max: 3,
			},
		])).toBe(60);
	});

	test('ends at 0 without plans', () => {
		expect(readSliderEndAmount([])).toBe(0);
	});
});

describe('isUnlockedPlan', () => {
	test.each([
		[2500, true],
		[2499, false],
		[null, false],
	])('unlocks a 25.00 plan at %j cents: %j', (amountCents, isUnlocked) => {
		expect(isUnlockedPlan({
			code: 'pro',
			name: 'Pro',
			amount: '25.00',
			currency: 'EUR',
			interval: '{"months":1}',
			beneficiaries_max: 1,
		}, amountCents)).toBe(isUnlocked);
	});
});

describe('pickAmountPlan', () => {
	test.each([
		[3000, { code: 'pro', extraCents: 500 }],
		[5000, { code: 'team', extraCents: 0 }],
		[3500, { code: 'pro', extraCents: 1000 }],
		[8000, { code: 'team', extraCents: 3000 }],
		[1050, { code: 'basic', extraCents: 50 }],
		[500, null],
		[null, null],
	])('picks at %j cents: %j', (amountCents, expectedPick) => {
		const amountPick = pickAmountPlan([
			{
				code: 'team',
				name: 'Team',
				amount: '50.00',
				currency: 'EUR',
				interval: '{"months":1}',
				beneficiaries_max: 5,
			},
			{
				code: 'basic',
				name: 'Basic',
				amount: '10.00',
				currency: 'EUR',
				interval: '{"months":1}',
				beneficiaries_max: 1,
			},
			{
				code: 'pro',
				name: 'Pro',
				amount: 25,
				currency: 'EUR',
				interval: '{"months":1}',
				beneficiaries_max: 3,
			},
		], amountCents);

		if (expectedPick === null) {
			expect(amountPick).toBeNull();
		}
		else {
			expect(amountPick).toMatchObject({
				pickedPlan: { code: expectedPick.code },
				extraCents: expectedPick.extraCents,
			});
		}
	});
});

describe('composePickLine', () => {
	test('names the plan with its extra', () => {
		expect(composePickLine({
			pickedPlan: {
				code: 'team',
				name: 'Team',
				amount: '50.00',
				currency: 'EUR',
				interval: '{"months":1}',
				beneficiaries_max: 5,
			},
			extraCents: 3000,
		})).toBe('Team monthly, with 30.00 EUR extra');
	});

	test('names the plan alone at its price', () => {
		expect(composePickLine({
			pickedPlan: {
				code: 'team',
				name: 'Team',
				amount: '50.00',
				currency: 'EUR',
				interval: '{"months":1}',
				beneficiaries_max: 5,
			},
			extraCents: 0,
		})).toBe('Team monthly');
	});

	test('says no plan is unlocked', () => {
		expect(composePickLine(null)).toBe('No plan unlocked at this amount');
	});
});

describe('readBillingPeriod', () => {
	test.each([
		['{"months":1}', 'monthly'],
		['{"months":12}', 'yearly'],
	])('reads %s as %s', (planInterval, billingPeriod) => {
		expect(readBillingPeriod({
			code: 'team-month',
			name: 'Team',
			amount: 25,
			currency: 'EUR',
			interval: planInterval,
			beneficiaries_max: 3,
		})).toBe(billingPeriod);
	});

	test('refuses a plan neither monthly nor yearly', () => {
		expect(() => {
			return readBillingPeriod({
				code: 'team-quarter',
				name: 'Team',
				amount: 70,
				currency: 'EUR',
				interval: '{"months":3}',
				beneficiaries_max: 3,
			});
		}).toThrow(new Error(
			'Plan "team-quarter" bills every "3 months", neither monthly nor yearly',
		));
	});
});

describe('filterPeriodPlans', () => {
	test('keeps the yearly plans', () => {
		expect(filterPeriodPlans([
			{
				code: 'basic-month',
				name: 'Basic',
				amount: 10,
				currency: 'EUR',
				interval: '{"months":1}',
				beneficiaries_max: 1,
			},
			{
				code: 'basic-year',
				name: 'Basic',
				amount: 100,
				currency: 'EUR',
				interval: '{"months":12}',
				beneficiaries_max: 1,
			},
			{
				code: 'team-month',
				name: 'Team',
				amount: 25,
				currency: 'EUR',
				interval: '{"months":1}',
				beneficiaries_max: 3,
			},
			{
				code: 'team-year',
				name: 'Team',
				amount: 250,
				currency: 'EUR',
				interval: '{"months":12}',
				beneficiaries_max: 3,
			},
			{
				code: 'pro-month',
				name: 'Pro',
				amount: 50,
				currency: 'EUR',
				interval: '{"months":1}',
				beneficiaries_max: 10,
			},
			{
				code: 'pro-year',
				name: 'Pro',
				amount: 500,
				currency: 'EUR',
				interval: '{"months":12}',
				beneficiaries_max: 10,
			},
		], 'yearly')).toEqual([
			{
				code: 'basic-year',
				name: 'Basic',
				amount: 100,
				currency: 'EUR',
				interval: '{"months":12}',
				beneficiaries_max: 1,
			},
			{
				code: 'team-year',
				name: 'Team',
				amount: 250,
				currency: 'EUR',
				interval: '{"months":12}',
				beneficiaries_max: 3,
			},
			{
				code: 'pro-year',
				name: 'Pro',
				amount: 500,
				currency: 'EUR',
				interval: '{"months":12}',
				beneficiaries_max: 10,
			},
		]);
	});
});

describe('clickPricePlan', () => {
	test('a yearly price button picks yearly at its price', () => {
		expect(clickPricePlan({
			code: 'team-year',
			name: 'Team',
			amount: '250.00',
			currency: 'EUR',
			interval: '{"months":12}',
			beneficiaries_max: 3,
		})).toEqual({ pickedPeriod: 'yearly', amountText: '250' });
	});
});

describe('pickChosenPlan', () => {
	test.each([
		['monthly', { code: 'pro-month', extraCents: 25000 }],
		['yearly', { code: 'team-year', extraCents: 5000 }],
	])('picks from the %s plans at 300: %j', (pickedPeriod, expectedPick) => {
		expect(pickChosenPlan([
			{
				code: 'basic-month',
				name: 'Basic',
				amount: 10,
				currency: 'EUR',
				interval: '{"months":1}',
				beneficiaries_max: 1,
			},
			{
				code: 'basic-year',
				name: 'Basic',
				amount: 100,
				currency: 'EUR',
				interval: '{"months":12}',
				beneficiaries_max: 1,
			},
			{
				code: 'team-month',
				name: 'Team',
				amount: 25,
				currency: 'EUR',
				interval: '{"months":1}',
				beneficiaries_max: 3,
			},
			{
				code: 'team-year',
				name: 'Team',
				amount: 250,
				currency: 'EUR',
				interval: '{"months":12}',
				beneficiaries_max: 3,
			},
			{
				code: 'pro-month',
				name: 'Pro',
				amount: 50,
				currency: 'EUR',
				interval: '{"months":1}',
				beneficiaries_max: 10,
			},
			{
				code: 'pro-year',
				name: 'Pro',
				amount: 500,
				currency: 'EUR',
				interval: '{"months":12}',
				beneficiaries_max: 10,
			},
		], {
			pickedPeriod: pickedPeriod as 'monthly' | 'yearly',
			amountText: '300',
		})).toMatchObject({
			pickedPlan: { code: expectedPick.code },
			extraCents: expectedPick.extraCents,
		});
	});

	test('picks nothing under the picked period\'s cheapest plan', () => {
		expect(pickChosenPlan([
			{
				code: 'basic-month',
				name: 'Basic',
				amount: 10,
				currency: 'EUR',
				interval: '{"months":1}',
				beneficiaries_max: 1,
			},
			{
				code: 'basic-year',
				name: 'Basic',
				amount: 100,
				currency: 'EUR',
				interval: '{"months":12}',
				beneficiaries_max: 1,
			},
			{
				code: 'team-month',
				name: 'Team',
				amount: 25,
				currency: 'EUR',
				interval: '{"months":1}',
				beneficiaries_max: 3,
			},
			{
				code: 'team-year',
				name: 'Team',
				amount: 250,
				currency: 'EUR',
				interval: '{"months":12}',
				beneficiaries_max: 3,
			},
			{
				code: 'pro-month',
				name: 'Pro',
				amount: 50,
				currency: 'EUR',
				interval: '{"months":1}',
				beneficiaries_max: 10,
			},
			{
				code: 'pro-year',
				name: 'Pro',
				amount: 500,
				currency: 'EUR',
				interval: '{"months":12}',
				beneficiaries_max: 10,
			},
		], {
			pickedPeriod: 'yearly',
			amountText: '90',
		})).toBeNull();
	});
});

describe('groupPlanCards', () => {
	test('holds each name\'s monthly and yearly plan in one card', () => {
		expect(groupPlanCards([
			{
				code: 'basic-month',
				name: 'Basic',
				amount: 10,
				currency: 'EUR',
				interval: '{"months":1}',
				beneficiaries_max: 1,
			},
			{
				code: 'team-month',
				name: 'Team',
				amount: 25,
				currency: 'EUR',
				interval: '{"months":1}',
				beneficiaries_max: 3,
			},
			{
				code: 'basic-year',
				name: 'Basic',
				amount: 100,
				currency: 'EUR',
				interval: '{"months":12}',
				beneficiaries_max: 1,
			},
		])).toEqual([
			{
				cardName: 'Basic',
				periodPlans: {
					monthly: {
						code: 'basic-month',
						name: 'Basic',
						amount: 10,
						currency: 'EUR',
						interval: '{"months":1}',
						beneficiaries_max: 1,
					},
					yearly: {
						code: 'basic-year',
						name: 'Basic',
						amount: 100,
						currency: 'EUR',
						interval: '{"months":12}',
						beneficiaries_max: 1,
					},
				},
			},
			{
				cardName: 'Team',
				periodPlans: {
					monthly: {
						code: 'team-month',
						name: 'Team',
						amount: 25,
						currency: 'EUR',
						interval: '{"months":1}',
						beneficiaries_max: 3,
					},
				},
			},
		]);
	});
});

describe('readPriceMarks', () => {
	test.each([
		[
			'monthly',
			[
				{ markLabel: '10 €', markPercent: 10 / 60 * 100 },
				{ markLabel: '50 €', markPercent: 50 / 60 * 100 },
			],
		],
		[
			'yearly',
			[
				{ markLabel: '100 €', markPercent: 100 / 600 * 100 },
				{ markLabel: '500 €', markPercent: 500 / 600 * 100 },
			],
		],
	])('marks the %s prices: %j', (billingPeriod, priceMarks) => {
		expect(readPriceMarks([
			{
				code: 'basic-month',
				name: 'Basic',
				amount: 10,
				currency: 'EUR',
				interval: '{"months":1}',
				beneficiaries_max: 1,
			},
			{
				code: 'basic-year',
				name: 'Basic',
				amount: 100,
				currency: 'EUR',
				interval: '{"months":12}',
				beneficiaries_max: 1,
			},
			{
				code: 'pro-month',
				name: 'Pro',
				amount: 50,
				currency: 'EUR',
				interval: '{"months":1}',
				beneficiaries_max: 10,
			},
			{
				code: 'pro-year',
				name: 'Pro',
				amount: 500,
				currency: 'EUR',
				interval: '{"months":12}',
				beneficiaries_max: 10,
			},
		], billingPeriod as 'monthly' | 'yearly')).toEqual(priceMarks);
	});

	test('marks a free plan at the start of an empty slider', () => {
		expect(readPriceMarks([
			{
				code: 'free-month',
				name: 'Free',
				amount: 0,
				currency: 'CHF',
				interval: '{"months":1}',
				beneficiaries_max: 1,
			},
		], 'monthly')).toEqual([{ markLabel: '0 CHF', markPercent: 0 }]);
	});
});

describe('readPeriodSliderEnd', () => {
	test.each([
		['monthly', 60],
		['yearly', 600],
	])('ends the %s slider at %j', (billingPeriod, sliderEndAmount) => {
		expect(readPeriodSliderEnd([
			{
				code: 'pro-month',
				name: 'Pro',
				amount: 50,
				currency: 'EUR',
				interval: '{"months":1}',
				beneficiaries_max: 10,
			},
			{
				code: 'pro-year',
				name: 'Pro',
				amount: 500,
				currency: 'EUR',
				interval: '{"months":12}',
				beneficiaries_max: 10,
			},
		], billingPeriod as 'monthly' | 'yearly')).toBe(sliderEndAmount);
	});
});

describe('composePriceButtonLabel', () => {
	test.each([
		['25.00', 'EUR', '{"months":1}', '25 € / mo'],
		['250', 'EUR', '{"months":12}', '250 € / yr'],
		['24.90', 'USD', '{"months":1}', '24.90 $ / mo'],
		['30', 'CHF', '{"months":12}', '30 CHF / yr'],
	])('labels %j %s every %s: %j', (
		planAmount,
		currencyCode,
		planInterval,
		buttonLabel,
	) => {
		expect(composePriceButtonLabel({
			code: 'team',
			name: 'Team',
			amount: planAmount,
			currency: currencyCode,
			interval: planInterval,
			beneficiaries_max: 3,
		})).toBe(buttonLabel);
	});
});

describe('composeAmountUnit', () => {
	test.each([
		['monthly', '€ / month'],
		['yearly', '€ / year'],
	])('appends the %s unit: %j', (billingPeriod, amountUnit) => {
		expect(composeAmountUnit('EUR', billingPeriod as 'monthly' | 'yearly'))
			.toBe(amountUnit);
	});
});

describe('readPlanFeatures', () => {
	test.each([
		[undefined, []],
		[null, []],
		[['1 seat', 'Email support'], ['1 seat', 'Email support']],
	])('reads features %j as %j', (planFeatures, featureLines) => {
		expect(readPlanFeatures({
			code: 'basic-month',
			name: 'Basic',
			amount: 10,
			currency: 'EUR',
			interval: '{"months":1}',
			beneficiaries_max: 1,
			features: planFeatures,
		})).toEqual(featureLines);
	});

	test('refuses features that are not an array of strings', () => {
		expect(() => {
			return readPlanFeatures({
				code: 'basic-month',
				name: 'Basic',
				amount: 10,
				currency: 'EUR',
				interval: '{"months":1}',
				beneficiaries_max: 1,
				features: '["1 seat"]',
			});
		}).toThrow(new Error(
			'Plan "basic-month" lists features "[\\"1 seat\\"]",'
			+ ' not an array of strings',
		));
	});
});

describe('readCardFeatures', () => {
	test('lists the monthly plan\'s features', () => {
		expect(readCardFeatures({
			cardName: 'Team',
			periodPlans: {
				monthly: {
					code: 'team-month',
					name: 'Team',
					amount: 25,
					currency: 'EUR',
					interval: '{"months":1}',
					beneficiaries_max: 3,
					features: ['3 seats'],
				},
				yearly: {
					code: 'team-year',
					name: 'Team',
					amount: 250,
					currency: 'EUR',
					interval: '{"months":12}',
					beneficiaries_max: 3,
					features: ['3 seats', 'Yearly only'],
				},
			},
		})).toEqual(['3 seats']);
	});

	test('lists the yearly plan\'s features on a yearly-only card', () => {
		expect(readCardFeatures({
			cardName: 'Pro',
			periodPlans: {
				yearly: {
					code: 'pro-year',
					name: 'Pro',
					amount: 500,
					currency: 'EUR',
					interval: '{"months":12}',
					beneficiaries_max: 10,
					features: ['10 seats'],
				},
			},
		})).toEqual(['10 seats']);
	});

	test('lists nothing on a card with no plan', () => {
		expect(readCardFeatures({ cardName: 'Gold', periodPlans: {} }))
			.toEqual([]);
	});
});

describe('readMarkLeft', () => {
	test.each([
		[0, 'calc(0% + 4px)'],
		[50, 'calc(50% + 0px)'],
		[100, 'calc(100% + -4px)'],
	])('puts the %j%% mark under the thumb: %j', (markPercent, markLeft) => {
		expect(readMarkLeft(markPercent)).toBe(markLeft);
	});
});

describe('hasNoRenewingSubscription', () => {
	test.each([
		[[], true],
		[[true], true],
		[[false], false],
		[[true, false], false],
	])('live subscriptions cancelling at period end %j: %j', (
		cancelFlags,
		isOffered,
	) => {
		expect(hasNoRenewingSubscription(cancelFlags.map((cancelFlag, rowIndex) => {
			return {
				id: rowIndex + 1,
				plan: { code: 'team-month', name: 'Team' },
				provider: 'mollie',
				status: cancelFlag
					? 'canceled'
					: 'active',
				current_period_end: '2026-12-24T00:00:00Z',
				cancel_at_period_end: cancelFlag,
				roles: ['manager'],
			};
		}))).toBe(isOffered);
	});
});

describe('readPaidCheckout', () => {
	test('nothing stored reads null', () => {
		expect(readPaidCheckout(null)).toBe(null);
	});

	test('a stored checkout reads back', () => {
		expect(readPaidCheckout(
			'{"subscription":7,"provider":"mollie","plan":"team-month"'
			+ ',"custom_amount":"30.00"}',
		)).toEqual({
			subscription: 7,
			provider: 'mollie',
			plan: 'team-month',
			custom_amount: '30.00',
		});
	});

	test('a bare subscription id is refused', () => {
		expect(() => readPaidCheckout('7'))
			.toThrow(new Error('Unreadable paid checkout "7"'));
	});
});

describe('readConfirmProgress', () => {
	test.each([
		[{ status: 'pending', sync_queued: false }, { doneSteps: 0, failure: null }],
		[{ status: 'pending', sync_queued: true }, { doneSteps: 1, failure: null }],
		[{ status: 'active', sync_queued: false }, { doneSteps: 1, failure: null }],
		[
			{ status: 'expired', sync_queued: false },
			{
				doneSteps: 0,
				failure: {
					kind: 'unpaid',
					message: 'The payment was not completed.',
				},
			},
		],
		[
			{ status: 'canceled', sync_queued: false },
			{
				doneSteps: 0,
				failure: {
					kind: 'unpaid',
					message: 'The payment was not completed.',
				},
			},
		],
	])('confirm %j: %j', (confirmAnswer, activationProgress) => {
		expect(readConfirmProgress(confirmAnswer)).toEqual(activationProgress);
	});
});

describe('readMineProgress', () => {
	test.each([
		[[], { doneSteps: 1, failure: null }],
		[
			[{ id: 7, status: 'pending', roles: ['manager'] }],
			{ doneSteps: 1, failure: null },
		],
		[
			[{ id: 8, status: 'active', roles: ['manager', 'beneficiary'] }],
			{ doneSteps: 1, failure: null },
		],
		[
			[{ id: 7, status: 'active', roles: ['manager'] }],
			{ doneSteps: 2, failure: null },
		],
		[
			[{
				id: 7,
				status: 'active',
				roles: ['manager', 'beneficiary'],
				access_granted: false,
			}],
			{ doneSteps: 2, failure: null },
		],
		[
			[{
				id: 7,
				status: 'active',
				roles: ['manager', 'beneficiary'],
				access_granted: true,
			}],
			{ doneSteps: 3, failure: null },
		],
	])('subscription 7 in /mine %j: %j', (mineRows, activationProgress) => {
		expect(readMineProgress(mineRows.map((mineRow) => {
			return {
				...mineRow,
				plan: { code: 'team-month', name: 'Team' },
				provider: 'mollie',
				current_period_end: null,
				cancel_at_period_end: false,
				roles: mineRow.roles as ('manager' | 'beneficiary')[],
			};
		}), 7)).toEqual(activationProgress);
	});
});

describe('readTriedProgress', () => {
	test.each([
		[{ doneSteps: 1, failure: null }, 19, { doneSteps: 1, failure: null }],
		[
			{ doneSteps: 1, failure: null },
			20,
			{
				doneSteps: 1,
				failure: {
					kind: 'slow',
					message: 'Your payment is still being processed.'
						+ ' Refresh this page in a few minutes.',
				},
			},
		],
		[{ doneSteps: 2, failure: null }, 19, { doneSteps: 2, failure: null }],
		[
			{ doneSteps: 2, failure: null },
			20,
			{
				doneSteps: 2,
				failure: null,
				waitNotice: 'Your payment went through and your subscription is'
					+ ' active. Access is taking longer than usual: you can close'
					+ ' this window, it will turn on by itself within a few minutes.',
			},
		],
		[
			{ doneSteps: 0, failure: { kind: 'request', message: 'Down' } },
			20,
			{ doneSteps: 0, failure: { kind: 'request', message: 'Down' } },
		],
	] as const)('%j after %j tries: %j', (
		activationProgress,
		activationTries,
		triedProgress,
	) => {
		expect(readTriedProgress(activationProgress, activationTries))
			.toEqual(triedProgress);
	});
});

describe('composeActivationSteps', () => {
	test('the step after the done ones is current', () => {
		expect(composeActivationSteps({ doneSteps: 1, failure: null })).toEqual([
			{ label: 'Payment received', stepState: 'done' },
			{ label: 'Subscription active', stepState: 'current' },
			{ label: 'Access granted', stepState: 'waiting' },
		]);
	});

	test('a failure marks the current step failed', () => {
		expect(composeActivationSteps({
			doneSteps: 0,
			failure: { kind: 'unpaid', message: 'The payment was not completed.' },
		})).toEqual([
			{ label: 'Payment received', stepState: 'failed' },
			{ label: 'Subscription active', stepState: 'waiting' },
			{ label: 'Access granted', stepState: 'waiting' },
		]);
	});

	test('access granted stays current while its wait is noticed', () => {
		expect(composeActivationSteps({
			doneSteps: 2,
			failure: null,
			waitNotice: 'Access is taking longer than usual.',
		})).toEqual([
			{ label: 'Payment received', stepState: 'done' },
			{ label: 'Subscription active', stepState: 'done' },
			{ label: 'Access granted', stepState: 'current' },
		]);
	});

	test('three done steps leave none current', () => {
		expect(composeActivationSteps({ doneSteps: 3, failure: null })).toEqual([
			{ label: 'Payment received', stepState: 'done' },
			{ label: 'Subscription active', stepState: 'done' },
			{ label: 'Access granted', stepState: 'done' },
		]);
	});
});

describe('isActivationFinished', () => {
	test.each([
		[{ doneSteps: 2, failure: null }, false],
		[{ doneSteps: 3, failure: null }, true],
		[{ doneSteps: 1, failure: { kind: 'slow', message: 'Slow' } }, true],
		[{ doneSteps: 2, failure: null, waitNotice: 'Late' }, false],
	] as const)('%j: %j', (activationProgress, isFinished) => {
		expect(isActivationFinished(activationProgress)).toBe(isFinished);
	});
});

describe('isActivationClosable', () => {
	test.each([
		[{ doneSteps: 2, failure: null }, false],
		[{ doneSteps: 2, failure: null, waitNotice: 'Late' }, true],
		[{ doneSteps: 3, failure: null }, true],
		[{ doneSteps: 1, failure: { kind: 'slow', message: 'Slow' } }, true],
	] as const)('%j: %j', (activationProgress, isClosable) => {
		expect(isActivationClosable(activationProgress)).toBe(isClosable);
	});
});

describe('composeProviderLabel', () => {
	test.each([
		['mollie', 'Mollie'],
		['stripe', 'Stripe'],
	])('%j: %j', (providerName, providerLabel) => {
		expect(composeProviderLabel(providerName)).toBe(providerLabel);
	});

	test('an unknown provider is refused', () => {
		expect(() => composeProviderLabel('paypal'))
			.toThrow(new Error('Unknown provider "paypal"'));
	});
});

describe('readOtherProvider', () => {
	test.each([
		['mollie', 'stripe'],
		['stripe', 'mollie'],
	])('%j: %j', (providerName, otherProvider) => {
		expect(readOtherProvider(providerName)).toBe(otherProvider);
	});
});

describe('composePreviewLines', () => {
	test('lists the first period, the unused time, then what is due today', () => {
		expect(composePreviewLines({
			currency: 'EUR',
			lines: [
				{ label: 'Pro', amount: '4.00' },
				{ label: 'Unused time of plan Basic', amount: '-6.00' },
			],
			due_today: '2.00',
			due_today_period: { start: '2027-01-04', end: '2027-02-04' },
			credited_at: '2027-01-04T10:00:00.000Z',
		})).toEqual([
			{ label: 'Pro', amountText: '4.00 €' },
			{ label: 'Unused time of plan Basic', amountText: '-6.00 €' },
			{
				label: 'Due today, for 2027-01-04 → 2027-02-04',
				amountText: '2.00 €',
			},
		]);
	});
});
