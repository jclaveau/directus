// Point 52 A: a preset giving a protocol out of the tested scope.
export default {
	format: 'scalabus/1',
	entries: [
		{
			type: 'auth-provider-preset',
			name: 'corp-ldap',
			config: { PROTOCOL: 'ldap', CLIENT_URL: 'ldap://127.0.0.1:1' },
		},
	],
};
