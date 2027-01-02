import { useEnv } from '@directus/env';
import { InvalidPayloadError, ServiceUnavailableError } from '@directus/errors';
import { resolveMx } from 'node:dns/promises';
import { domainToASCII } from 'node:url';
import { getAuthProviders } from '../../utils/get-auth-providers.js';
import { canVouchEmail } from './verified-email.js';

/** The DNS answers telling the domain, or its MX record, does not exist */
const NO_RECORD_CODES = ['ENOTFOUND', 'ENODATA'];

/**
 * 172.1 A: refuses an address whose domain can't receive mail: no such domain,
 * no MX record, or a null MX (RFC 7505).
 *
 * `eve@gmail.fr` → `"gmail.fr" receives no mail.`
 *
 * @throws InvalidPayloadError naming the domain
 * @throws ServiceUnavailableError when the DNS server doesn't answer
 */
export async function refuseUnmailableDomain(address: string): Promise<void> {
	if (useEnv()['AUTH_EMAIL_REFUSE_UNMAILABLE_DOMAIN'] === false) {
		return;
	}

	const mailDomain = domainOf(address);

	if (!await receivesMail(mailDomain)) {
		throw new InvalidPayloadError({
			reason: `${JSON.stringify(mailDomain)} receives no mail`,
		});
	}
}

/**
 * 225 B, 227 A: the providers whose login may prove the address, in the order
 * the dialog offers them. First those whose `AUTH_<P>_MAIL_SERVERS` holds a
 * mail server of the address's domain, itself or a parent of it: `google.com`
 * takes the `aspmx.l.google.com` a Workspace domain lists. Then, in configured
 * order, every other provider able to vouch an address (`canVouchEmail`),
 * whose link verifies whichever address it proves.
 *
 * `ana@gmail.com`, MX `gmail-smtp-in.l.google.com`,
 * `AUTH_MOCKOPENID_MAIL_SERVERS=google.com`, mockoauth vouching addresses
 * → `['mockopenid', 'mockoauth']`
 *
 * @throws ServiceUnavailableError when the DNS server doesn't answer
 */
export async function listAddressProvingProviders(
	address: string,
): Promise<string[]> {
	const env = useEnv();

	const configuredProviders = getAuthProviders().map(({ name, protocol }) => {
		const upperName = name.toUpperCase();

		return {
			providerName: name,
			hostedServers: (env[`AUTH_${upperName}_MAIL_SERVERS`] ?? []) as string[],
			vouchesAddress: canVouchEmail(protocol, {
				emailVerifiedKey: env[`AUTH_${upperName}_EMAIL_VERIFIED_KEY`],
				emailsUrl: env[`AUTH_${upperName}_EMAILS_URL`],
			}),
		};
	});

	const hostingProviders = await listMailHostingProviders(
		address,
		configuredProviders,
	);

	return [
		...hostingProviders,
		...configuredProviders
			.filter(({ providerName, vouchesAddress }) => {
				return vouchesAddress && !hostingProviders.includes(providerName);
			})
			.map(({ providerName }) => providerName),
	];
}

/** 225 B: the providers whose mail servers hold an MX host of the address */
async function listMailHostingProviders(
	address: string,
	configuredProviders: { providerName: string; hostedServers: string[] }[],
): Promise<string[]> {
	if (configuredProviders.every(({ hostedServers }) => hostedServers.length === 0)) {
		return [];
	}

	const mailServers = await readMailServers(domainOf(address));

	return configuredProviders
		.filter(({ hostedServers }) => {
			return mailServers.some((mailServer) => {
				return hostedServers.some((hostedServer) => {
					const serverSuffix = hostedServer.toLowerCase();

					return mailServer === serverSuffix
						|| mailServer.endsWith(`.${serverSuffix}`);
				});
			});
		})
		.map(({ providerName }) => providerName);
}

function domainOf(address: string): string {
	return address.slice(address.lastIndexOf('@') + 1);
}

async function receivesMail(mailDomain: string): Promise<boolean> {
	return (await readMailServers(mailDomain)).length > 0;
}

/** The lowercase hosts of the domain's MX records, none for a null MX */
async function readMailServers(mailDomain: string): Promise<string[]> {
	try {
		const mxRecords = await resolveMx(domainToASCII(mailDomain));

		return mxRecords
			.map(({ exchange }) => exchange.toLowerCase().replace(/\.$/, ''))
			.filter((exchange) => exchange !== '');
	}
	catch (error: any) {
		if (NO_RECORD_CODES.includes(error.code)) {
			return [];
		}

		throw new ServiceUnavailableError({
			service: 'dns',
			reason: `Could not check that ${JSON.stringify(mailDomain)} receives mail:`
				+ ` ${JSON.stringify(error.code ?? error.message)}`,
		});
	}
}
