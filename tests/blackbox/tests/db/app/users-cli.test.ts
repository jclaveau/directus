import config, { getUrl, paths } from '@common/config';
import { defineFeature, loadFeature } from '@common/cucumber';
import vendors, { type Vendor } from '@common/get-dbs-to-test';
import { USER } from '@common/variables';
import { spawn } from 'child_process';
import { load as loadYaml } from 'js-yaml';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { describe, expect } from 'vitest';

const feature = loadFeature('./tests/db/app/users-cli.feature');

const AUTH = `Bearer ${USER.ADMIN.TOKEN}`;
const PRINTED_UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/m;

type CommandCell = { run: string; options: Record<string, string> };
type ResultCell = { code: number; printed: string | null; logged: string[] };
type AccountRow = { id: string; role: string; status: string; emails: string };
type LoginRow = { email: string; password: string; code: string };

/** Its own process: the shell the command is for, not an in-process call */
function runCommand(vendor: Vendor, { run, options }: CommandCell) {
	const commandArguments = Object.entries(options)
		.flatMap(([optionName, optionValue]) => [`--${optionName}`, optionValue]);

	return new Promise<ResultCell>((resolve, reject) => {
		const cli = spawn(
			'node',
			[paths.cli, ...run.split(' '), ...commandArguments],
			{
				cwd: paths.cwd,
				env: {
					...config.envs[vendor],
					LOG_LEVEL: 'error',
					LOG_STYLE: 'raw',
				},
			},
		);

		let output = '';

		for (const stream of [cli.stdout, cli.stderr]) {
			stream.on('data', (chunk) => (output += String(chunk)));
		}

		cli.on('error', reject);

		cli.on('close', (exitCode) => {
			resolve({
				code: Number(exitCode),
				printed: PRINTED_UUID.exec(output)?.[0] ?? null,
				logged: output
					.split('\n')
					.filter((line) => line.startsWith('{'))
					.map((line) => JSON.parse(line).msg),
			});
		});
	});
}

describe.each(vendors)('%s', (vendor) => {
	defineFeature(feature, (defineScenario) => {
		for (const { title: scenarioTitle } of feature.scenarios) {
			defineScenario(scenarioTitle, ({ given, when, then, and }) => {
				const keyByName = new Map([['run', randomUUID()]]);

				function withKeys(text: string): string {
					return text.replaceAll(/<([\w-]+)>/g, (_match, keyName) => {
						const knownKey = keyByName.get(keyName);

						if (knownKey === undefined) {
							throw new Error(`"<${keyName}>" names no key yet`);
						}

						return knownKey;
					});
				}

				given('these roles:', async (roles: { id: string }[]) => {
					for (const { id: roleCell } of roles) {
						const roleId = randomUUID();
						keyByName.set(roleCell.slice(1, -1), roleId);

						const createdRole = await request(getUrl(vendor))
							.post('/roles')
							.send({ id: roleId, name: `users-cli-${roleId}` })
							.set('Authorization', AUTH);

						expect(createdRole.statusCode).toEqual(200);
					}
				});

				when('these commands run:', async (
					rows: { command: string; result: string }[],
				) => {
					for (const { command, result } of rows) {
						const commandResult = await runCommand(
							vendor,
							loadYaml(withKeys(command)) as CommandCell,
						);

						const { printed } = loadYaml(result) as ResultCell;

						if (printed !== null && commandResult.printed !== null) {
							keyByName.set(printed.slice(1, -1), commandResult.printed);
						}

						expect(commandResult).toEqual(loadYaml(withKeys(result)));
					}
				});

				then.optional('these accounts are stored:', async (
					accounts: AccountRow[],
				) => {
					for (const { id, emails, ...columns } of accounts) {
						const storedAccount = await request(getUrl(vendor))
							.get(`/users/${withKeys(id)}`)
							.query({ fields: 'role,status,emails.address,emails.contact' })
							.set('Authorization', AUTH);

						expect(storedAccount.body.data).toEqual({
							role: withKeys(columns.role),
							status: columns.status,
							emails: loadYaml(withKeys(emails)),
						});
					}
				});

				and('these logins are answered:', async (logins: LoginRow[]) => {
					for (const { email, password, code } of logins) {
						const login = await request(getUrl(vendor))
							.post('/auth/login/email')
							.send({ email: withKeys(email), password });

						expect(login.statusCode).toEqual(Number(code));
					}
				});
			});
		}
	});
}, 60_000);
