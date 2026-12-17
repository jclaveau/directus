import { createTestingPinia } from '@pinia/testing';
import { InvalidDateAdjustmentError } from '@directus/utils';
import { setActivePinia } from 'pinia';
import { beforeEach, expect, test, vi } from 'vitest';
import { applyConditions } from './apply-conditions';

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
		dateAdjustmentError: new InvalidDateAdjustmentError(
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
		dateAdjustmentError: new InvalidDateAdjustmentError(
			'"$NOW(-1 dya)" holds no date adjustment',
		),
	});
});
