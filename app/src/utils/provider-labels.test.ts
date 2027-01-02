import { describe, expect, test } from 'vitest';
import { describeProvider } from './provider-labels';

describe('describeProvider', () => {
	test('keeps the label and icon the settings give', () => {
		expect(describeProvider({
			name: 'azure',
			label: 'Company login',
			icon: 'business',
			protocol: 'openid',
		})).toEqual({
			name: 'azure',
			label: 'Company login',
			icon: 'business',
		});
	});

	test('falls back to the formatted name and the account icon', () => {
		expect(describeProvider({ name: 'my-azure', protocol: 'openid' })).toEqual({
			name: 'my-azure',
			label: 'My Azure',
			icon: 'account_circle',
		});
	});
});
