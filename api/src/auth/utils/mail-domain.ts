import { useEnv } from '@directus/env';
import { InvalidPayloadError, ServiceUnavailableError } from '@directus/errors';
import { resolveMx } from 'node:dns/promises';
import { domainToASCII } from 'node:url';
import { getAuthProviders } from '../../utils/get-auth-providers.js';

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
	if (useEnv()['AUTH_EMAIL_CHECK_DOMAIN'] === false) {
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
 * 225 B: the providers whose `AUTH_<P>_MAIL_SERVERS` holds a mail server of
 * the address's domain, itself or a parent of it: `google.com` takes the
 * `aspmx.l.google.com` a Workspace domain lists, so its login may prove it.
 *
 * `ada@school.fr`, MX `aspmx.l.google.com`, `AUTH_GOOGLE_MAIL_SERVERS=google.com`
 * → `['google']`
 *
 * @throws ServiceUnavailableError when the DNS server doesn't answer
 */
export async function listAddressProvingProviders(
	address: string,
): Promise<string[]> {
	const env = useEnv();

	const serversByProvider = getAuthProviders().map(({ name }) => {
		const hostedServers = env[`AUTH_${name.toUpperCase()}_MAIL_SERVERS`];

		return {
			providerName: name,
			hostedServers: (hostedServers ?? []) as string[],
		};
	});

	if (serversByProvider.every(({ hostedServers }) => hostedServers.length === 0)) {
		return [];
	}

	const mailServers = await readMailServers(domainOf(address));

	return serversByProvider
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
