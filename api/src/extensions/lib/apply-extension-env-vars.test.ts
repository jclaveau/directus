import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { EnvVarDeclaration } from '@directus/env';
import { expect, onTestFinished, test } from 'vitest';
import {
	applyExtensionEnvVars,
	type ExtensionEnvVarDeclarers,
	findUndeclaredEnvVars,
} from './apply-extension-env-vars.js';

test('casts the declared variables from their raw values or defaults', () => {
	const liveEnv: Record<string, unknown> = { CACHE_TTL: '5m' };
	const envVarDeclarers: ExtensionEnvVarDeclarers = new Map();

	applyExtensionEnvVars({
		extensionName: 'subscriptions',
		extensionEnvVars: [{
			entryName: 'trials',
			prefix: 'SUBSCRIPTIONS_',
			vars: {
				SUBSCRIPTIONS_TRIAL_DAYS: { type: 'number', default: 14 },
				SUBSCRIPTIONS_CODE: { type: 'string' },
				SUBSCRIPTIONS_LIVE: { type: 'boolean', default: false },
				SUBSCRIPTIONS_NOTE: { type: 'false | string', default: false },
			},
		}],
		envVarDeclarers,
		rawEnvVarValues: { SUBSCRIPTIONS_CODE: '0123', SUBSCRIPTIONS_LIVE: 'true' },
		liveEnv,
	});

	expect(liveEnv).toEqual({
		CACHE_TTL: '5m',
		SUBSCRIPTIONS_TRIAL_DAYS: 14,
		SUBSCRIPTIONS_CODE: '0123',
		SUBSCRIPTIONS_LIVE: true,
		SUBSCRIPTIONS_NOTE: false,
	});

	expect([...envVarDeclarers.keys()]).toEqual([
		'SUBSCRIPTIONS_TRIAL_DAYS',
		'SUBSCRIPTIONS_CODE',
		'SUBSCRIPTIONS_LIVE',
		'SUBSCRIPTIONS_NOTE',
	]);
});

test('refuses every misfit at once and writes nothing', () => {
	const liveEnv: Record<string, unknown> = {};

	const envVarDeclarers: ExtensionEnvVarDeclarers = new Map([[
		'SUBSCRIPTIONS_SHARED',
		{ extensionName: 'billing', envVarDeclaration: { type: 'string' } },
	]]);

	expect(() => {
		return applyExtensionEnvVars({
			extensionName: 'subscriptions',
			extensionEnvVars: [
				{
					entryName: 'trials',
					prefix: 'SUBSCRIPTIONS_',
					vars: {
						SUBSCRIPTIONS_PORT: { type: 'number' },
						SUBSCRIPTIONS_SHARED: { type: 'number' },
						SUBSCRIPTIONS_DAYS: { type: 'number', default: 3 },
					},
				},
				{
					entryName: 'cache',
					prefix: 'CACHE_',
					vars: { CACHE_TTL: { type: 'string' } },
				},
			],
			envVarDeclarers,
			rawEnvVarValues: {
				SUBSCRIPTIONS_PORT: 'abc',
				SUBSCRIPTIONS_SHARED: '7',
				CACHE_TTL: '5m',
			},
			liveEnv,
		});
	}).toThrow(new Error([
		'Extension "subscriptions": "SUBSCRIPTIONS_PORT" is "abc",'
		+ ' which is not a number.',
		'Extension "subscriptions" declares "SUBSCRIPTIONS_SHARED" "number",'
		+ ' which extension "billing" declares "string".',
		'Extension "subscriptions" declares the prefix "CACHE_", which is core\'s.',
		'Extension "subscriptions" declares "CACHE_TTL", which core declares.',
	].join('\n')));

	expect(liveEnv).toEqual({});
	expect([...envVarDeclarers.keys()]).toEqual(['SUBSCRIPTIONS_SHARED']);
});

test('refuses a name under a core prefix its prefix is not under', () => {
	const liveEnv: Record<string, unknown> = {};

	expect(() => {
		return applyExtensionEnvVars({
			extensionName: 'maintenance',
			extensionEnvVars: [{
				entryName: 'trials',
				prefix: 'ASSETS_',
				vars: { ASSETS_CONTENT_SECURITY_POLICY_FOO: { type: 'string' } },
			}],
			envVarDeclarers: new Map(),
			rawEnvVarValues: { ASSETS_CONTENT_SECURITY_POLICY_FOO: 'bar' },
			liveEnv,
		});
	}).toThrow(new Error(
		'Env variable "ASSETS_CONTENT_SECURITY_POLICY_FOO" is under the core'
		+ ' prefix "ASSETS_CONTENT_SECURITY_POLICY_"; name its prefix under it.',
	));

	expect(liveEnv).toEqual({});
});

test('accepts the same name another extension declares as the same type', () => {
	const liveEnv: Record<string, unknown> = {};

	const envVarDeclarers: ExtensionEnvVarDeclarers = new Map([[
		'SUBSCRIPTIONS_SHARED',
		{ extensionName: 'billing', envVarDeclaration: { type: 'number' } },
	]]);

	applyExtensionEnvVars({
		extensionName: 'subscriptions',
		extensionEnvVars: [{
			entryName: 'trials',
			prefix: 'SUBSCRIPTIONS_',
			vars: { SUBSCRIPTIONS_SHARED: { type: 'number' } },
		}],
		envVarDeclarers,
		rawEnvVarValues: { SUBSCRIPTIONS_SHARED: '7' },
		liveEnv,
	});

	expect(liveEnv).toEqual({ SUBSCRIPTIONS_SHARED: 7 });
});

test('refuses a name another extension declares with another default', () => {
	const liveEnv: Record<string, unknown> = {};

	const envVarDeclarers: ExtensionEnvVarDeclarers = new Map([[
		'ACME_TTL',
		{
			extensionName: 'acme',
			envVarDeclaration: { type: 'number', default: 10 },
		},
	]]);

	expect(() => {
		applyExtensionEnvVars({
			extensionName: 'beta',
			extensionEnvVars: [{
				entryName: 'trials',
				prefix: 'ACME_',
				vars: { ACME_TTL: { type: 'number', default: 60 } },
			}],
			envVarDeclarers,
			rawEnvVarValues: {},
			liveEnv,
		});
	}).toThrow(new Error(
		'Extension "beta" declares "ACME_TTL" default 60,'
		+ ' which extension "acme" declares 10.',
	));

	expect(liveEnv).toEqual({});
});

test('refuses a name another extension gives another regex default', () => {
	const liveEnv: Record<string, unknown> = {};

	expect(() => {
		applyExtensionEnvVars({
			extensionName: 'beta',
			extensionEnvVars: [{
				entryName: 'replica',
				prefix: 'DB_REPLICA_',
				vars: { DB_REPLICA_HOST_MATCH: { type: 'regex', default: /^db-/ } },
			}],
			envVarDeclarers: new Map([[
				'DB_REPLICA_HOST_MATCH',
				{
					extensionName: 'alpha',
					envVarDeclaration: { type: 'regex', default: /^pg-/ },
				},
			]]),
			rawEnvVarValues: {},
			liveEnv,
		});
	}).toThrow(new Error(
		'Extension "beta" declares "DB_REPLICA_HOST_MATCH" default /^db-/,'
		+ ' which extension "alpha" declares /^pg-/.',
	));

	expect(liveEnv).toEqual({});
});

test('prints a regex default as written against another extension\'s none', () => {
	const liveEnv: Record<string, unknown> = {};

	expect(() => {
		applyExtensionEnvVars({
			extensionName: 'beta',
			extensionEnvVars: [{
				entryName: 'replica',
				prefix: 'DB_REPLICA_',
				vars: { DB_REPLICA_HOST_MATCH: { type: 'regex', default: /^db-/ } },
			}],
			envVarDeclarers: new Map([[
				'DB_REPLICA_HOST_MATCH',
				{
					extensionName: 'alpha',
					envVarDeclaration: { type: 'regex' },
				},
			]]),
			rawEnvVarValues: {},
			liveEnv,
		});
	}).toThrow(new Error(
		'Extension "beta" declares "DB_REPLICA_HOST_MATCH" default /^db-/,'
		+ ' which extension "alpha" declares without one.',
	));

	expect(liveEnv).toEqual({});
});

test('casts a regex default as written', () => {
	const liveEnv: Record<string, unknown> = {};

	applyExtensionEnvVars({
		extensionName: 'beta',
		extensionEnvVars: [{
			entryName: 'replica',
			prefix: 'DB_REPLICA_',
			vars: { DB_REPLICA_HOST_MATCH: { type: 'regex', default: /^db-/ } },
		}],
		envVarDeclarers: new Map(),
		rawEnvVarValues: {},
		liveEnv,
	});

	expect(liveEnv).toEqual({ DB_REPLICA_HOST_MATCH: /^db-/ });
});

test('accepts a name another extension gives the same regex default', () => {
	const liveEnv: Record<string, unknown> = {};

	applyExtensionEnvVars({
		extensionName: 'beta',
		extensionEnvVars: [{
			entryName: 'replica',
			prefix: 'DB_REPLICA_',
			vars: { DB_REPLICA_HOST_MATCH: { type: 'regex', default: /^db-/ } },
		}],
		envVarDeclarers: new Map([[
			'DB_REPLICA_HOST_MATCH',
			{
				extensionName: 'alpha',
				envVarDeclaration: { type: 'regex', default: /^db-/ },
			},
		]]),
		rawEnvVarValues: {},
		liveEnv,
	});

	expect(liveEnv).toEqual({ DB_REPLICA_HOST_MATCH: /^db-/ });
});

test('refuses a default on a name another extension declares without one', () => {
	const liveEnv: Record<string, unknown> = {};

	const envVarDeclarers: ExtensionEnvVarDeclarers = new Map([[
		'DB_REPLICA_PORT',
		{ extensionName: 'alpha', envVarDeclaration: { type: 'number' } },
	]]);

	expect(() => {
		applyExtensionEnvVars({
			extensionName: 'beta',
			extensionEnvVars: [{
				entryName: 'trials',
				prefix: 'DB_REPLICA_',
				vars: { DB_REPLICA_PORT: { type: 'number', default: 5432 } },
			}],
			envVarDeclarers,
			rawEnvVarValues: {},
			liveEnv,
		});
	}).toThrow(new Error(
		'Extension "beta" declares "DB_REPLICA_PORT" default 5432,'
		+ ' which extension "alpha" declares without one.',
	));

	expect(liveEnv).toEqual({});
});

test('refuses no default on a name another extension declares with one', () => {
	const liveEnv: Record<string, unknown> = {};

	const envVarDeclarers: ExtensionEnvVarDeclarers = new Map([[
		'DB_REPLICA_PORT',
		{
			extensionName: 'beta',
			envVarDeclaration: { type: 'number', default: 5432 },
		},
	]]);

	expect(() => {
		applyExtensionEnvVars({
			extensionName: 'alpha',
			extensionEnvVars: [{
				entryName: 'trials',
				prefix: 'DB_REPLICA_',
				vars: { DB_REPLICA_PORT: { type: 'number' } },
			}],
			envVarDeclarers,
			rawEnvVarValues: { DB_REPLICA_PORT: '5433' },
			liveEnv,
		});
	}).toThrow(new Error(
		'Extension "beta" declares "DB_REPLICA_PORT" default 5432,'
		+ ' which extension "alpha" declares without one.',
	));

	expect(liveEnv).toEqual({});
});

test('refuses a default and no default on one name unset, in two lines', () => {
	const liveEnv: Record<string, unknown> = {};

	const envVarDeclarers: ExtensionEnvVarDeclarers = new Map([[
		'DB_REPLICA_PORT',
		{
			extensionName: 'beta',
			envVarDeclaration: { type: 'number', default: 5432 },
		},
	]]);

	expect(() => {
		applyExtensionEnvVars({
			extensionName: 'alpha',
			extensionEnvVars: [{
				entryName: 'trials',
				prefix: 'DB_REPLICA_',
				vars: { DB_REPLICA_PORT: { type: 'number' } },
			}],
			envVarDeclarers,
			rawEnvVarValues: {},
			liveEnv,
		});
	}).toThrow(new Error(
		'Extension "beta" declares "DB_REPLICA_PORT" default 5432,'
		+ ' which extension "alpha" declares without one.\n'
		+ 'Extension "alpha": "DB_REPLICA_PORT" is not set.',
	));

	expect(liveEnv).toEqual({});
});

test('accepts a default: undefined as no default', () => {
	const liveEnv: Record<string, unknown> = {};

	applyExtensionEnvVars({
		extensionName: 'beta',
		extensionEnvVars: [{
			entryName: 'trials',
			prefix: 'DB_REPLICA_',
			vars: { DB_REPLICA_PORT: { type: 'number' } },
		}],
		envVarDeclarers: new Map([[
			'DB_REPLICA_PORT',
			{
				extensionName: 'alpha',
				// A JavaScript bundle can write it, which the type refuses
				envVarDeclaration: {
					type: 'number',
					default: undefined,
				} as unknown as EnvVarDeclaration,
			},
		]]),
		rawEnvVarValues: { DB_REPLICA_PORT: '5433' },
		liveEnv,
	});

	expect(liveEnv).toEqual({ DB_REPLICA_PORT: 5433 });
});

test('refuses a default one entry gives a name its other entry declares', () => {
	const liveEnv: Record<string, unknown> = {};

	expect(() => {
		applyExtensionEnvVars({
			extensionName: 'billing',
			extensionEnvVars: [
				{
					entryName: 'invoices',
					prefix: 'BILLING_',
					vars: { BILLING_PORT: { type: 'number' } },
				},
				{
					entryName: 'audit',
					prefix: 'BILLING_',
					vars: { BILLING_PORT: { type: 'number', default: 5 } },
				},
			],
			envVarDeclarers: new Map(),
			rawEnvVarValues: { BILLING_PORT: '7' },
			liveEnv,
		});
	}).toThrow(new Error(
		'Extension "billing" declares "BILLING_PORT" default 5 in entry "audit",'
		+ ' which its entry "invoices" declares without one.',
	));

	expect(liveEnv).toEqual({});
});

test('refuses no default one entry gives a name its other entry defaults', () => {
	const liveEnv: Record<string, unknown> = {};

	expect(() => {
		applyExtensionEnvVars({
			extensionName: 'billing',
			extensionEnvVars: [
				{
					entryName: 'audit',
					prefix: 'BILLING_',
					vars: { BILLING_PORT: { type: 'number', default: 5 } },
				},
				{
					entryName: 'invoices',
					prefix: 'BILLING_',
					vars: { BILLING_PORT: { type: 'number' } },
				},
			],
			envVarDeclarers: new Map(),
			rawEnvVarValues: { BILLING_PORT: '7' },
			liveEnv,
		});
	}).toThrow(new Error(
		'Extension "billing" declares "BILLING_PORT" default 5 in entry "audit",'
		+ ' which its entry "invoices" declares without one.',
	));

	expect(liveEnv).toEqual({});
});

test('accepts a name two entries of one extension declare alike', () => {
	const liveEnv: Record<string, unknown> = {};

	applyExtensionEnvVars({
		extensionName: 'billing',
		extensionEnvVars: [
			{
				entryName: 'invoices',
				prefix: 'BILLING_',
				vars: {
					BILLING_PORT: { type: 'number', default: 5 },
					BILLING_HOST: { type: 'string' },
				},
			},
			{
				entryName: 'audit',
				prefix: 'BILLING_',
				vars: {
					BILLING_PORT: { type: 'number', default: 5 },
					BILLING_HOST: { type: 'string' },
				},
			},
		],
		envVarDeclarers: new Map(),
		rawEnvVarValues: { BILLING_HOST: 'billing.local' },
		liveEnv,
	});

	expect(liveEnv).toEqual({ BILLING_PORT: 5, BILLING_HOST: 'billing.local' });
});

test('refuses a name two entries of one extension declare as two types', () => {
	const liveEnv: Record<string, unknown> = {};

	expect(() => {
		applyExtensionEnvVars({
			extensionName: 'billing',
			extensionEnvVars: [
				{
					entryName: 'invoices',
					prefix: 'BILLING_',
					vars: { BILLING_PORT: { type: 'number' } },
				},
				{
					entryName: 'audit',
					prefix: 'BILLING_',
					vars: { BILLING_PORT: { type: 'string' } },
				},
			],
			envVarDeclarers: new Map(),
			rawEnvVarValues: { BILLING_PORT: '7' },
			liveEnv,
		});
	}).toThrow(new Error(
		'Extension "billing" declares "BILLING_PORT" "string" in entry "audit",'
		+ ' which its entry "invoices" declares "number".',
	));

	expect(liveEnv).toEqual({});
});

test('refuses a name two entries of one extension give two defaults', () => {
	const liveEnv: Record<string, unknown> = {};

	expect(() => {
		applyExtensionEnvVars({
			extensionName: 'billing',
			extensionEnvVars: [
				{
					entryName: 'invoices',
					prefix: 'BILLING_',
					vars: { BILLING_PORT: { type: 'number', default: 5 } },
				},
				{
					entryName: 'audit',
					prefix: 'BILLING_',
					vars: { BILLING_PORT: { type: 'number', default: 6 } },
				},
			],
			envVarDeclarers: new Map(),
			rawEnvVarValues: {},
			liveEnv,
		});
	}).toThrow(new Error(
		'Extension "billing" declares "BILLING_PORT" default 6 in entry "audit",'
		+ ' which its entry "invoices" declares 5.',
	));

	expect(liveEnv).toEqual({});
});

test('refuses a name two entries of one extension give two regex defaults', () => {
	const liveEnv: Record<string, unknown> = {};

	expect(() => {
		applyExtensionEnvVars({
			extensionName: 'billing',
			extensionEnvVars: [
				{
					entryName: 'invoices',
					prefix: 'BILLING_',
					vars: { BILLING_HOST_MATCH: { type: 'regex', default: /^pg-/ } },
				},
				{
					entryName: 'audit',
					prefix: 'BILLING_',
					vars: { BILLING_HOST_MATCH: { type: 'regex', default: /^db-/ } },
				},
			],
			envVarDeclarers: new Map(),
			rawEnvVarValues: {},
			liveEnv,
		});
	}).toThrow(new Error(
		'Extension "billing" declares "BILLING_HOST_MATCH" default /^db-/'
		+ ' in entry "audit", which its entry "invoices" declares /^pg-/.',
	));

	expect(liveEnv).toEqual({});
});

test('prints a regex default one entry gives against its other\'s none', () => {
	const liveEnv: Record<string, unknown> = {};

	expect(() => {
		applyExtensionEnvVars({
			extensionName: 'billing',
			extensionEnvVars: [
				{
					entryName: 'invoices',
					prefix: 'BILLING_',
					vars: { BILLING_HOST_MATCH: { type: 'regex' } },
				},
				{
					entryName: 'audit',
					prefix: 'BILLING_',
					vars: { BILLING_HOST_MATCH: { type: 'regex', default: /^db-/ } },
				},
			],
			envVarDeclarers: new Map(),
			rawEnvVarValues: { BILLING_HOST_MATCH: '^db-' },
			liveEnv,
		});
	}).toThrow(new Error(
		'Extension "billing" declares "BILLING_HOST_MATCH" default /^db-/'
		+ ' in entry "audit", which its entry "invoices" declares without one.',
	));

	expect(liveEnv).toEqual({});
});

test('accepts two entries of one extension giving one regex default', () => {
	const liveEnv: Record<string, unknown> = {};

	applyExtensionEnvVars({
		extensionName: 'billing',
		extensionEnvVars: [
			{
				entryName: 'invoices',
				prefix: 'BILLING_',
				vars: { BILLING_HOST_MATCH: { type: 'regex', default: /^db-/ } },
			},
			{
				entryName: 'audit',
				prefix: 'BILLING_',
				vars: { BILLING_HOST_MATCH: { type: 'regex', default: /^db-/ } },
			},
		],
		envVarDeclarers: new Map(),
		rawEnvVarValues: {},
		liveEnv,
	});

	expect(liveEnv).toEqual({ BILLING_HOST_MATCH: /^db-/ });
});

test('refuses a variable without a default left unset', () => {
	const liveEnv: Record<string, unknown> = {};

	expect(() => {
		applyExtensionEnvVars({
			extensionName: 'subscriptions',
			extensionEnvVars: [{
				entryName: 'trials',
				prefix: 'SUBSCRIPTIONS_',
				vars: {
					SUBSCRIPTIONS_TRIAL_DAYS: { type: 'number' },
					SUBSCRIPTIONS_NOTE: { type: 'false | string', default: false },
				},
			}],
			envVarDeclarers: new Map(),
			rawEnvVarValues: {},
			liveEnv,
		});
	}).toThrow(new Error(
		'Extension "subscriptions": "SUBSCRIPTIONS_TRIAL_DAYS" is not set.',
	));

	expect(liveEnv).toEqual({});
});

test('casts a variable without a default set directly or from its _FILE', () => {
	const secretDir = mkdtempSync(join(tmpdir(), 'extension-env-file-'));
	onTestFinished(() => rmSync(secretDir, { recursive: true }));
	writeFileSync(join(secretDir, 'key'), 'sk_live_abc\n');
	const liveEnv: Record<string, unknown> = {};

	applyExtensionEnvVars({
		extensionName: 'subscriptions',
		extensionEnvVars: [{
			entryName: 'trials',
			prefix: 'SUBSCRIPTIONS_',
			vars: {
				SUBSCRIPTIONS_TRIAL_DAYS: { type: 'number' },
				SUBSCRIPTIONS_KEY: { type: 'string' },
			},
		}],
		envVarDeclarers: new Map(),
		rawEnvVarValues: {
			SUBSCRIPTIONS_TRIAL_DAYS: '30',
			SUBSCRIPTIONS_KEY_FILE: join(secretDir, 'key'),
		},
		liveEnv,
	});

	expect(liveEnv).toEqual({
		SUBSCRIPTIONS_TRIAL_DAYS: 30,
		SUBSCRIPTIONS_KEY: 'sk_live_abc',
	});
});

test('reads a declared variable from the file its _FILE variable names', () => {
	const secretDir = mkdtempSync(join(tmpdir(), 'extension-env-file-'));
	onTestFinished(() => rmSync(secretDir, { recursive: true }));
	writeFileSync(join(secretDir, 'key'), 'sk_live_abc\n');
	writeFileSync(join(secretDir, 'days'), '30\n');
	const liveEnv: Record<string, unknown> = {};

	applyExtensionEnvVars({
		extensionName: 'subscriptions',
		extensionEnvVars: [{
			entryName: 'trials',
			prefix: 'SUBSCRIPTIONS_',
			vars: {
				SUBSCRIPTIONS_KEY: { type: 'string' },
				SUBSCRIPTIONS_DAYS: { type: 'number', default: 14 },
			},
		}],
		envVarDeclarers: new Map(),
		rawEnvVarValues: {
			SUBSCRIPTIONS_KEY_FILE: join(secretDir, 'key'),
			SUBSCRIPTIONS_DAYS_FILE: join(secretDir, 'days'),
		},
		liveEnv,
	});

	expect(liveEnv).toEqual({
		SUBSCRIPTIONS_KEY: 'sk_live_abc',
		SUBSCRIPTIONS_DAYS: 30,
	});
});

test('refuses a _FILE variable whose file cannot be read', () => {
	const liveEnv: Record<string, unknown> = {};

	expect(() => {
		applyExtensionEnvVars({
			extensionName: 'subscriptions',
			extensionEnvVars: [{
				entryName: 'trials',
				prefix: 'SUBSCRIPTIONS_',
				vars: { SUBSCRIPTIONS_KEY: { type: 'string' } },
			}],
			envVarDeclarers: new Map(),
			rawEnvVarValues: { SUBSCRIPTIONS_KEY_FILE: '/missing/key' },
			liveEnv,
		});
	}).toThrow(new Error(
		'Extension "subscriptions": Failed to read value from file'
		+ ' "/missing/key", defined in environment variable'
		+ ' "SUBSCRIPTIONS_KEY_FILE".',
	));

	expect(liveEnv).toEqual({});
});

test('refuses a _FILE variable that is not a path', () => {
	const liveEnv: Record<string, unknown> = {};

	expect(() => {
		applyExtensionEnvVars({
			extensionName: 'subscriptions',
			extensionEnvVars: [{
				entryName: 'trials',
				prefix: 'SUBSCRIPTIONS_',
				vars: { SUBSCRIPTIONS_KEY: { type: 'string', default: 'sk_test' } },
			}],
			envVarDeclarers: new Map(),
			rawEnvVarValues: { SUBSCRIPTIONS_KEY_FILE: 123 },
			liveEnv,
		});
	}).toThrow(new Error(
		'Extension "subscriptions": "SUBSCRIPTIONS_KEY_FILE" is 123,'
		+ ' which is not a file path.',
	));

	expect(liveEnv).toEqual({});
});

test('refuses a variable set both directly and through its _FILE variable', () => {
	const liveEnv: Record<string, unknown> = {};

	expect(() => {
		applyExtensionEnvVars({
			extensionName: 'subscriptions',
			extensionEnvVars: [{
				entryName: 'trials',
				prefix: 'SUBSCRIPTIONS_',
				vars: { SUBSCRIPTIONS_KEY: { type: 'string' } },
			}],
			envVarDeclarers: new Map(),
			rawEnvVarValues: {
				SUBSCRIPTIONS_KEY: 'sk_live_env',
				SUBSCRIPTIONS_KEY_FILE: '/run/secrets/key',
			},
			liveEnv,
		});
	}).toThrow(new Error(
		'Extension "subscriptions": "SUBSCRIPTIONS_KEY" and'
		+ ' "SUBSCRIPTIONS_KEY_FILE" are both set. Set only one.',
	));

	expect(liveEnv).toEqual({});
});

test('refuses a secret file value without printing it', () => {
	const secretDir = mkdtempSync(join(tmpdir(), 'extension-env-file-'));
	onTestFinished(() => rmSync(secretDir, { recursive: true }));
	writeFileSync(join(secretDir, 'key'), 'sk_live_abc\n');

	expect(() => {
		applyExtensionEnvVars({
			extensionName: 'subscriptions',
			extensionEnvVars: [{
				entryName: 'trials',
				prefix: 'SUBSCRIPTIONS_',
				vars: { SUBSCRIPTIONS_KEY: { type: 'number' } },
			}],
			envVarDeclarers: new Map(),
			rawEnvVarValues: { SUBSCRIPTIONS_KEY_FILE: join(secretDir, 'key') },
			liveEnv: {},
		});
	}).toThrow(new Error(
		'Extension "subscriptions": "SUBSCRIPTIONS_KEY" is not a number.',
	));
});

test('counts the _FILE variable of a declared name as declared', () => {
	expect(findUndeclaredEnvVars({
		rawEnvVarNames: ['SUBSCRIPTIONS_KEY_FILE', 'SUBSCRIPTIONS_KYE_FILE'],
		envVarDeclarers: new Map([[
			'SUBSCRIPTIONS_KEY',
			{ extensionName: 'subscriptions', envVarDeclaration: { type: 'string' } },
		]]),
		extensionPrefixes: new Set(['SUBSCRIPTIONS_']),
	})).toEqual(['SUBSCRIPTIONS_KYE_FILE']);
});

test('finds the names set under a declared prefix that nobody declares', () => {
	expect(findUndeclaredEnvVars({
		rawEnvVarNames: [
			'CACHE_TTL',
			'CACHE_TTLL',
			'SUBSCRIPTIONS_TRIAL_DAYS',
			'SUBSCRIPTIONS_TRIAL_DAY',
			'PM2_HOME',
			'HOME',
		],
		envVarDeclarers: new Map([[
			'SUBSCRIPTIONS_TRIAL_DAYS',
			{ extensionName: 'subscriptions', envVarDeclaration: { type: 'number' } },
		]]),
		extensionPrefixes: new Set(['SUBSCRIPTIONS_']),
	})).toEqual(['CACHE_TTLL', 'SUBSCRIPTIONS_TRIAL_DAY']);
});

test('finds a typo under a library prefix core forwards', () => {
	expect(findUndeclaredEnvVars({
		rawEnvVarNames: ['DB_HOST', 'DB_HOTS', 'HSTS_MAX_AGES', 'DB_SSL__CA'],
		envVarDeclarers: new Map(),
		extensionPrefixes: new Set(),
	})).toEqual(['DB_HOTS', 'HSTS_MAX_AGES']);
});
