import { expect, test } from 'vitest';
import { fillComputedUserFields } from './computed-user-fields.js';

test('fills the computed fields from the nested rows, then drops the rows', () => {
	const items = [
		{
			id: 1,
			__computed_contact_email_rows: [
				{
					id: 'b',
					user: 1,
					address: 'ada@example.com',
					contact: true,
					date_created: '2026-02-01T10:00:00Z',
				},
			],
			__computed_primary_identity_rows: [
				{
					id: 'a',
					user: 1,
					kind: 'github',
					value: 'octocat',
					date_created: '2026-01-01T10:00:00Z',
				},
			],
		},
		{
			id: 2,
			__computed_contact_email_rows: [],
			__computed_primary_identity_rows: [
				{
					id: 'c',
					user: 2,
					kind: 'github',
					value: 'hubot',
					date_created: '2026-01-01T10:00:00Z',
				},
			],
		},
	];

	fillComputedUserFields(
		[
			{
				type: 'field',
				name: 'contact_email',
				fieldKey: 'contact_email',
			},
			{
				type: 'field',
				name: 'primary_identifier',
				fieldKey: 'shown_as',
			},
		],
		items,
	);

	expect(items).toEqual([
		{ id: 1, contact_email: 'ada@example.com', shown_as: 'ada@example.com' },
		{ id: 2, contact_email: null, shown_as: 'github:hubot' },
	]);
});

test('fills null for a user whose rows are unread', () => {
	const item = {
		id: 1,
		__computed_contact_email_rows: null,
		__computed_primary_identity_rows: null,
	};

	fillComputedUserFields(
		[
			{
				type: 'field',
				name: 'primary_identifier',
				fieldKey: 'primary_identifier',
			},
		],
		item,
	);

	expect(item).toEqual({ id: 1, primary_identifier: null });
});

test('fills null for a reader whose rows were never read', () => {
	const item = { id: 1 };

	fillComputedUserFields(
		[
			{
				type: 'field',
				name: 'contact_email',
				fieldKey: 'contact_email',
			},
		],
		item,
	);

	expect(item).toEqual({ id: 1, contact_email: null });
});

test('fills nothing when no computed field is asked', () => {
	const item = { id: 1, first_name: 'Ada' };

	fillComputedUserFields(
		[
			{
				type: 'field',
				name: 'first_name',
				fieldKey: 'first_name',
			},
		],
		item,
	);

	expect(item).toEqual({ id: 1, first_name: 'Ada' });
});
