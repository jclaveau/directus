import type { MailReader, SentMailCell } from '@common/mail-steps';
import { ImapFlow, type MailboxLockObject } from 'imapflow';

const GMAIL_DOMAIN = '@gmail.com';

type GmailAccount = {
	accountAddress: string;
	appPassword: string;
	/** The address before `@gmail.com`, which `+<tag>` extends */
	accountUser: string;
};

/**
 * The account the gmail project mails through, from the `CI_GMAIL_ADDRESS`
 * and `CI_GMAIL_APP_PASSWORD` secrets. A missing secret fails the run.
 */
export function gmailAccountFromEnv(): GmailAccount {
	const accountAddress = process.env['CI_GMAIL_ADDRESS'];
	const appPassword = process.env['CI_GMAIL_APP_PASSWORD'];

	if (!accountAddress || !appPassword) {
		throw new Error(
			'CI_GMAIL_ADDRESS and CI_GMAIL_APP_PASSWORD must both be set: the gmail'
			+ ' project mails through that account',
		);
	}

	if (!accountAddress.endsWith(GMAIL_DOMAIN)) {
		throw new Error(
			`CI_GMAIL_ADDRESS ${JSON.stringify(accountAddress)} must end with`
			+ ` ${JSON.stringify(GMAIL_DOMAIN)}`,
		);
	}

	return {
		accountAddress,
		appPassword,
		accountUser: accountAddress.slice(0, -GMAIL_DOMAIN.length),
	};
}

/** The env an instance mails through gmail's SMTP server with */
export function gmailSmtpEnv(gmailAccount: GmailAccount) {
	return {
		EMAIL_FROM: gmailAccount.accountAddress,
		EMAIL_SMTP_HOST: 'smtp.gmail.com',
		EMAIL_SMTP_PORT: '465',
		EMAIL_SMTP_SECURE: 'true',
		EMAIL_SMTP_IGNORE_TLS: 'false',
		EMAIL_SMTP_USER: gmailAccount.accountAddress,
		EMAIL_SMTP_PASSWORD: gmailAccount.appPassword,
	};
}

/**
 * Reads the account's mails over IMAP, in its All Mail mailbox: a mail the
 * account sends to its own `+<tag>` address is one message there, whichever
 * labels gmail gives it. Only the subject is read. The connection opens on the
 * first read; `closeReader` ends it.
 */
export function gmailMailReader(gmailAccount: GmailAccount) {
	let openedMailbox: Promise<{
		imapClient: ImapFlow;
		mailboxLock: MailboxLockObject;
	}> | undefined;

	async function readMailsTo(address: string): Promise<SentMailCell[]> {
		openedMailbox ??= openAllMail(gmailAccount);
		const { imapClient } = await openedMailbox;

		const messageUids = await imapClient.search(
			{ to: address },
			{ uid: true },
		);

		if (!Array.isArray(messageUids)) {
			throw new Error(
				`gmail answered the search for ${JSON.stringify(address)} with `
				+ `${JSON.stringify(messageUids)}`,
			);
		}

		if (messageUids.length === 0) {
			return [];
		}

		const fetchedMessages = await imapClient.fetchAll(
			messageUids,
			{ envelope: true },
			{ uid: true },
		);

		return fetchedMessages.map(({ uid, envelope }) => {
			if (envelope?.subject === undefined) {
				throw new Error(
					`gmail sent mail ${JSON.stringify(uid)} to `
					+ `${JSON.stringify(address)} without a subject`,
				);
			}

			return { subject: envelope.subject };
		});
	}

	async function closeReader() {
		if (openedMailbox === undefined) {
			return;
		}

		const { imapClient, mailboxLock } = await openedMailbox;
		mailboxLock.release();
		await imapClient.logout();
	}

	const mailReader: MailReader = {
		readMailsTo,
		// gmail takes seconds to file a mail it relayed, not milliseconds; the
		// wait stays inside the 60 s a scenario gets.
		deliveryTimeoutMs: 45_000,
		pollIntervalMs: 3_000,
	};

	return { ...mailReader, closeReader };
}

async function openAllMail(gmailAccount: GmailAccount) {
	const imapClient = new ImapFlow({
		host: 'imap.gmail.com',
		port: 993,
		secure: true,
		auth: {
			user: gmailAccount.accountAddress,
			pass: gmailAccount.appPassword,
		},
		logger: false,
	});

	await imapClient.connect();

	// Its name follows the account's language, its special use does not.
	const listedMailboxes = await imapClient.list();

	const allMailbox = listedMailboxes.find(({ specialUse }) => {
		return specialUse === '\\All';
	});

	if (allMailbox === undefined) {
		throw new Error(
			'gmail lists no \\All mailbox among '
			+ `${JSON.stringify(listedMailboxes.map(({ path }) => path))}:`
			+ ' tick "Show in IMAP" for All Mail in its label settings',
		);
	}

	const mailboxLock = await imapClient.getMailboxLock(allMailbox.path);

	return { imapClient, mailboxLock };
}
