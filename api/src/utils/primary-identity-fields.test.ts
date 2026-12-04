import { expect, test } from 'vitest';
import { fillPrimaryIdentityFields } from './primary-identity-fields.js';

test('fills the computed fields from the identity rows, then drops the rows', () => {
	const items = [
		{
			id: 1,
			__primary_identity_rows: [
				{
					id: 'b',
					user: 1,
					kind: 'email',
					value: 'ada@example.com',
					email: 'ada@example.com',
					primary: false,
					date_created: '2026-02-01T10:00:00Z',
				},
				{
					id: 'a',
					user: 1,
					kind: 'github',
					value: 'octocat',
					email: null,
					primary: true,
					date_created: '2026-01-01T10:00:00Z',
				},
			],
		},
		{
			id: 2,
			__primary_identity_rows: [
				{
					id: 'c',
					user: 2,
					kind: 'github',
					value: 'hubot',
					email: null,
					primary: true,
					date_created: '2026-01-01T10:00:00Z',
				},
			],
		},
	];

	fillPrimaryIdentityFields(
		[
			{
				type: 'field',
				name: 'primary_email',
				fieldKey: 'primary_email',
				whenCase: [],
			},
			{
				type: 'field',
				name: 'primary_identifier',
				fieldKey: 'shown_as',
				whenCase: [],
			},
		],
		items,
	);

	expect(items).toEqual([
		{ id: 1, primary_email: 'ada@example.com', shown_as: 'ada@example.com' },
		{ id: 2, primary_email: null, shown_as: 'github:hubot' },
	]);
});

test('fills null for a user whose identity rows are unread', () => {
	const item = { id: 1, __primary_identity_rows: null };

	fillPrimaryIdentityFields(
		[
			{
				type: 'field',
				name: 'primary_identifier',
				fieldKey: 'primary_identifier',
				whenCase: [],
			},
		],
		item,
	);

	expect(item).toEqual({ id: 1, primary_identifier: null });
});

test('fills null for a reader whose rows were never read', () => {
	const item = { id: 1 };

	fillPrimaryIdentityFields(
		[
			{
				type: 'field',
				name: 'primary_email',
				fieldKey: 'primary_email',
				whenCase: [],
			},
		],
		item,
	);

	expect(item).toEqual({ id: 1, primary_email: null });
});

test('fills nothing when no computed field is asked', () => {
	const item = { id: 1, first_name: 'Ada' };

	fillPrimaryIdentityFields(
		[
			{
				type: 'field',
				name: 'first_name',
				fieldKey: 'first_name',
				whenCase: [],
			},
		],
		item,
	);

	expect(item).toEqual({ id: 1, first_name: 'Ada' });
});
