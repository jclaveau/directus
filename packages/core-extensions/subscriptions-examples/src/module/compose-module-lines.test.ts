import { describe, expect, test } from 'vitest';
import {
	clickPeriodPlan,
	composeInvoiceLine,
	composePlanLine,
	composeSeatLine,
	composeSubscriptionLines,
	formatInterval,
	isLiveSubscription,
	composePickLine,
	isUnlockedPlan,
	filterPeriodPlans,
	groupPlanCards,
	normalizeCustomAmount,
	pickAmountPlan,
	pickTouchedPlan,
	readAmountCents,
	readBillingPeriod,
	readHoverNeedlePercent,
	readSliderEndAmount,
	slidePeriodAmount,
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

describe('slidePeriodAmount', () => {
	test('the yearly slider is touched last and keeps the monthly amount', () => {
		expect(slidePeriodAmount({
			touchedPeriod: 'monthly',
			periodAmounts: { monthly: '30', yearly: '100' },
		}, 'yearly', '300')).toEqual({
			touchedPeriod: 'yearly',
			periodAmounts: { monthly: '30', yearly: '300' },
		});
	});
});

describe('clickPeriodPlan', () => {
	test('a yearly card sets the yearly amount to its price', () => {
		expect(clickPeriodPlan({
			touchedPeriod: 'yearly',
			periodAmounts: { monthly: '30', yearly: '100' },
		}, {
			code: 'team-year',
			name: 'Team',
			amount: '250.00',
			currency: 'EUR',
			interval: '{"months":12}',
			beneficiaries_max: 3,
		})).toEqual({
			touchedPeriod: 'yearly',
			periodAmounts: { monthly: '30', yearly: '250' },
		});
	});
});

describe('pickTouchedPlan', () => {
	test.each([
		['monthly', { code: 'team-month', extraCents: 500 }],
		['yearly', { code: 'team-year', extraCents: 5000 }],
	])('picks from the %s slider: %j', (touchedPeriod, expectedPick) => {
		expect(pickTouchedPlan([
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
			touchedPeriod: touchedPeriod as 'monthly' | 'yearly',
			periodAmounts: { monthly: '30', yearly: '300' },
		})).toMatchObject({
			pickedPlan: { code: expectedPick.code },
			extraCents: expectedPick.extraCents,
		});
	});

	test('picks nothing under the touched period\'s cheapest plan', () => {
		expect(pickTouchedPlan([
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
			touchedPeriod: 'yearly',
			periodAmounts: { monthly: '30', yearly: '90' },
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

describe('readHoverNeedlePercent', () => {
	test.each([
		['yearly', 500, 50],
		['monthly', 60, null],
		['yearly', 0, null],
		['yearly', 200, 100],
	])('puts Team yearly on the %s slider ending at %j: %j', (
		billingPeriod,
		sliderEndAmount,
		needlePercent,
	) => {
		expect(readHoverNeedlePercent({
			code: 'team-year',
			name: 'Team',
			amount: 250,
			currency: 'EUR',
			interval: '{"months":12}',
			beneficiaries_max: 3,
		}, billingPeriod as 'monthly' | 'yearly', sliderEndAmount))
			.toBe(needlePercent);
	});

	test('shows no needle without a hovered plan', () => {
		expect(readHoverNeedlePercent(null, 'monthly', 60)).toBeNull();
	});
});
