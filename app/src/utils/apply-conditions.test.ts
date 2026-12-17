import { createTestingPinia } from '@pinia/testing';
import { InvalidDateAdjustmentError } from '@directus/utils';
import { setActivePinia } from 'pinia';
import { beforeEach, expect, test, vi } from 'vitest';
import { applyConditions } from './apply-conditions';
import { parseFilter } from './parse-filter';

vi.mock('./parse-filter', async (importOriginal) => {
	const parseFilterModule = await importOriginal<typeof import('./parse-filter')>();

	return { parseFilter: vi.fn(parseFilterModule.parseFilter) };
});

beforeEach(() => {
	setActivePinia(
		createTestingPinia({
			createSpy: vi.fn,
			initialState: {
				userStore: {
					currentUser: {
						id: '1',
						role: { id: '1' },
						roles: [{ id: '1' }],
					},
				},
			},
		}),
	);
});

test('a condition holding an unreadable $NOW names it on its field', () => {
	expect(applyConditions({ status: 'draft' }, {
		collection: 'articles',
		field: 'title',
		name: 'Title',
		type: 'string',
		schema: null,
		meta: {
			readonly: false,
			conditions: [
				{
					name: 'draft',
					rule: { status: { _eq: 'draft' } },
					readonly: true,
				},
				{
					name: 'overdue',
					rule: { due_on: { _lt: '$NOW(-1 dya)' } },
					hidden: true,
				},
			],
		},
	} as any)).toEqual({
		collection: 'articles',
		field: 'title',
		name: 'Title',
		type: 'string',
		schema: null,
		meta: {
			readonly: true,
			conditions: [
				{
					name: 'draft',
					rule: { status: { _eq: 'draft' } },
					readonly: true,
				},
				{
					name: 'overdue',
					rule: { due_on: { _lt: '$NOW(-1 dya)' } },
					hidden: true,
				},
			],
		},
		conditionDateAdjustmentError: new InvalidDateAdjustmentError(
			'"$NOW(-1 dya)" holds no date adjustment',
		),
	});
});

test('an unreadable $NOW in the only condition leaves the field as stored', () => {
	expect(applyConditions({ status: 'draft' }, {
		collection: 'articles',
		field: 'title',
		name: 'Title',
		type: 'string',
		schema: null,
		meta: {
			hidden: false,
			conditions: [
				{
					name: 'overdue',
					rule: { due_on: { _lt: '$NOW(-1 dya)' } },
					hidden: true,
				},
			],
		},
	} as any)).toEqual({
		collection: 'articles',
		field: 'title',
		name: 'Title',
		type: 'string',
		schema: null,
		meta: {
			hidden: false,
			conditions: [
				{
					name: 'overdue',
					rule: { due_on: { _lt: '$NOW(-1 dya)' } },
					hidden: true,
				},
			],
		},
		conditionDateAdjustmentError: new InvalidDateAdjustmentError(
			'"$NOW(-1 dya)" holds no date adjustment',
		),
	});
});

test('a matching condition holding no $NOW applies as is', () => {
	expect(applyConditions({ status: 'draft' }, {
		collection: 'articles',
		field: 'title',
		name: 'Title',
		type: 'string',
		schema: null,
		meta: {
			readonly: false,
			conditions: [
				{
					name: 'draft',
					rule: { status: { _eq: 'draft' } },
					readonly: true,
				},
			],
		},
	} as any)).toEqual({
		collection: 'articles',
		field: 'title',
		name: 'Title',
		type: 'string',
		schema: null,
		meta: {
			readonly: true,
			conditions: [
				{
					name: 'draft',
					rule: { status: { _eq: 'draft' } },
					readonly: true,
				},
			],
		},
	});
});

test('any other error of a condition parse is rethrown as is', () => {
	vi.mocked(parseFilter).mockImplementationOnce(() => {
		throw new Error('rule unreadable');
	});

	expect(() => {
		applyConditions({ status: 'draft' }, {
			collection: 'articles',
			field: 'title',
			name: 'Title',
			type: 'string',
			schema: null,
			meta: {
				conditions: [
					{
						name: 'draft',
						rule: { status: { _eq: 'draft' } },
						readonly: true,
					},
				],
			},
		} as any);
	}).toThrowError(new Error('rule unreadable'));
});
