import * as xmllintValidator from '@authenio/samlify-node-xmllint';
import { InvalidCredentialsError } from '@directus/errors';
import * as samlify from 'samlify';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createSamlAuthProtocol } from './saml-auth-protocol.js';

vi.mock('samlify', () => {
	return {
		setSchemaValidator: vi.fn(),
		ServiceProvider: vi.fn((spConfig) => ({ spConfig })),
		IdentityProvider: vi.fn((idpConfig) => ({ idpConfig })),
	};
});

vi.mock('@authenio/samlify-node-xmllint', () => ({ validate: vi.fn() }));

afterEach(() => {
	vi.clearAllMocks();
});

/** The kit `context.auth` would give: a base class, and stubbed helpers */
function createFakeContext() {
	class FakePasswordAuthProtocol {
		knex: unknown;
		schema: unknown;
		identityKind: string;

		constructor(options: any, config: any) {
			this.knex = options.knex;
			this.schema = options.schema;
			this.identityKind = config.provider;
		}
	}

	return {
		logger: { warn: vi.fn() },
		auth: {
			PasswordAuthProtocol: FakePasswordAuthProtocol,
			getConfigFromEnv: vi.fn((envPrefix: string) => ({ envPrefix })),
			resolveSsoIdentity: vi.fn(async () => ({ id: 'identity-1' })),
			isEmailUnverified: vi.fn(() => false),
		},
	};
}

describe('createSamlAuthProtocol', () => {
	test('registers the xmllint schema validator', () => {
		// as any: the context stub carries only what the factory reads
		createSamlAuthProtocol(createFakeContext() as any);

		expect(samlify.setSchemaValidator)
			.toHaveBeenCalledExactlyOnceWith(xmllintValidator);
	});

	test('builds its SP and IdP from AUTH_<P>_SP_ and AUTH_<P>_IDP_', () => {
		// as any: the context stub carries only what the factory reads
		const SamlAuthProtocol = createSamlAuthProtocol(createFakeContext() as any);

		// as any: knex and schema stubs stand for the real handles
		const samlProtocol = new SamlAuthProtocol(
			{ knex: 'knex-handle', schema: 'schema-overview' } as any,
			{ provider: 'okta' },
		);

		expect(samlProtocol).toMatchObject({
			knex: 'knex-handle',
			schema: 'schema-overview',
			identityKind: 'okta',
			config: { provider: 'okta' },
			sp: { spConfig: { envPrefix: 'AUTH_OKTA_SP' } },
			idp: { idpConfig: { envPrefix: 'AUTH_OKTA_IDP' } },
		});
	});

	test('a login has no local check', async () => {
		// as any: the context stub carries only what the factory reads
		const SamlAuthProtocol = createSamlAuthProtocol(createFakeContext() as any);

		// as any: knex, schema and user stubs stand for the real ones
		await expect(new SamlAuthProtocol(
			{ knex: 'knex-handle', schema: 'schema-overview' } as any,
			{ provider: 'saml' },
		).login({ id: 'user-1' } as any, {})).resolves.toBeUndefined();
	});
});

describe('SamlAuthProtocol getIdentity', () => {
	test('refuses a payload with no identifier', async () => {
		const fakeContext = createFakeContext();

		// as any: the context stub carries only what the factory reads
		const SamlAuthProtocol = createSamlAuthProtocol(fakeContext as any);

		// as any: knex and schema stubs stand for the real handles
		await expect(new SamlAuthProtocol(
			{ knex: 'knex-handle', schema: 'schema-overview' } as any,
			{ provider: 'saml', identifierKey: 'uid' },
		).getIdentity(
			{ mail: 'ada@example.com' },
			{ purpose: 'login', linkUserId: null },
		)).rejects.toThrow(new InvalidCredentialsError());

		expect(fakeContext.logger.warn).toHaveBeenCalledExactlyOnceWith(
			'[saml:saml] Failed to find user identifier for provider "saml"',
		);

		expect(fakeContext.auth.resolveSsoIdentity).not.toHaveBeenCalled();
	});

	test('a login resolves the identity of its lowercased subject', async () => {
		const fakeContext = createFakeContext();

		fakeContext.auth.resolveSsoIdentity.mockRejectedValueOnce(
			new InvalidCredentialsError(),
		);

		// as any: the context stub carries only what the factory reads
		const SamlAuthProtocol = createSamlAuthProtocol(fakeContext as any);

		// as any: knex and schema stubs stand for the real handles
		await expect(new SamlAuthProtocol(
			{ knex: 'knex-handle', schema: 'schema-overview' } as any,
			{
				provider: 'saml',
				requireVerifiedEmail: false,
				allowPublicRegistration: true,
				defaultRoleId: 'role-default',
				identifierKey: 'uid',
				emailKey: 'mail',
			},
		).getIdentity(
			{ uid: 'Ada', mail: 'ada@example.com' },
			{ purpose: 'login', linkUserId: null },
		)).rejects.toThrow(new InvalidCredentialsError());

		expect(fakeContext.auth.isEmailUnverified).toHaveBeenCalledWith(
			{
				provider: 'saml',
				requireVerifiedEmail: false,
				allowPublicRegistration: true,
				defaultRoleId: 'role-default',
				identifierKey: 'uid',
				emailKey: 'mail',
			},
			undefined,
		);

		expect(fakeContext.auth.resolveSsoIdentity).toHaveBeenCalledWith(
			{ knex: 'knex-handle', schema: 'schema-overview' },
			{
				logPrefix: '[saml:saml]',
				provider: 'saml',
				identifier: 'ada',
				email: 'ada@example.com',
				emailUnverified: false,
				userInfo: { uid: 'Ada', mail: 'ada@example.com' },
				scope: null,
				updatePayload: {},
				createPayload: {
					provider: 'saml',
					first_name: undefined,
					last_name: undefined,
					email: 'ada@example.com',
					external_identifier: 'ada',
					role: 'role-default',
				},
				hookMeta: {
					identifier: 'ada',
					provider: 'saml',
					providerPayload: { uid: 'Ada', mail: 'ada@example.com' },
				},
				allowPublicRegistration: true,
			},
			{ purpose: 'login', linkUserId: null },
		);
	});

	test('reads the default claims when the config names no key', async () => {
		const fakeContext = createFakeContext();

		// as any: the context stub carries only what the factory reads
		const SamlAuthProtocol = createSamlAuthProtocol(fakeContext as any);

		// as any: knex and schema stubs stand for the real handles
		await expect(new SamlAuthProtocol(
			{ knex: 'knex-handle', schema: 'schema-overview' } as any,
			{ provider: 'saml' },
		).getIdentity(
			{
				'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/nameidentifier':
					'Ada',
				'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress':
					'ada@example.com',
				'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/givenname':
					'Ada',
				'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/surname':
					'Lovelace',
			},
			{ purpose: 'login', linkUserId: null },
		)).resolves.toStrictEqual({ id: 'identity-1' });

		expect(fakeContext.auth.resolveSsoIdentity).toHaveBeenCalledWith(
			{ knex: 'knex-handle', schema: 'schema-overview' },
			expect.objectContaining({
				identifier: 'ada',
				email: 'ada@example.com',
				createPayload: {
					provider: 'saml',
					first_name: 'Ada',
					last_name: 'Lovelace',
					email: 'ada@example.com',
					external_identifier: 'ada',
					role: undefined,
				},
			}),
			{ purpose: 'login', linkUserId: null },
		);
	});

	test('a register hands its names, and no email, to the kit', async () => {
		const fakeContext = createFakeContext();

		// as any: the context stub carries only what the factory reads
		const SamlAuthProtocol = createSamlAuthProtocol(fakeContext as any);

		// as any: knex and schema stubs stand for the real handles
		await expect(new SamlAuthProtocol(
			{ knex: 'knex-handle', schema: 'schema-overview' } as any,
			{
				provider: 'saml',
				allowPublicRegistration: true,
				defaultRoleId: 'role-default',
				identifierKey: 'uid',
				emailKey: 'mail',
				givenNameKey: 'givenName',
				familyNameKey: 'sn',
			},
		).getIdentity(
			{ uid: 'Ada', givenName: 'Ada', sn: 'Lovelace' },
			{ purpose: 'register', linkUserId: null },
		)).resolves.toStrictEqual({ id: 'identity-1' });

		expect(fakeContext.auth.resolveSsoIdentity).toHaveBeenCalledWith(
			{ knex: 'knex-handle', schema: 'schema-overview' },
			{
				logPrefix: '[saml:saml]',
				provider: 'saml',
				identifier: 'ada',
				email: undefined,
				emailUnverified: false,
				userInfo: { uid: 'Ada', givenName: 'Ada', sn: 'Lovelace' },
				scope: null,
				updatePayload: {},
				createPayload: {
					provider: 'saml',
					first_name: 'Ada',
					last_name: 'Lovelace',
					email: undefined,
					external_identifier: 'ada',
					role: 'role-default',
				},
				hookMeta: {
					identifier: 'ada',
					provider: 'saml',
					providerPayload: { uid: 'Ada', givenName: 'Ada', sn: 'Lovelace' },
				},
				allowPublicRegistration: true,
			},
			{ purpose: 'register', linkUserId: null },
		);
	});

	test('flags the email unverified when the kit says so', async () => {
		const fakeContext = createFakeContext();

		fakeContext.auth.isEmailUnverified.mockReturnValueOnce(true);

		// as any: the context stub carries only what the factory reads
		const SamlAuthProtocol = createSamlAuthProtocol(fakeContext as any);

		// as any: knex and schema stubs stand for the real handles
		await new SamlAuthProtocol(
			{ knex: 'knex-handle', schema: 'schema-overview' } as any,
			{ provider: 'saml', identifierKey: 'uid', emailKey: 'mail' },
		).getIdentity(
			{ uid: 'Ada', mail: 'ada@example.com' },
			{ purpose: 'register', linkUserId: null },
		);

		expect(fakeContext.auth.resolveSsoIdentity).toHaveBeenCalledWith(
			{ knex: 'knex-handle', schema: 'schema-overview' },
			expect.objectContaining({ emailUnverified: true }),
			{ purpose: 'register', linkUserId: null },
		);
	});
});
