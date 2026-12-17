import type { MailReader, SentMailCell } from '@common/mail-steps';
import { ImapFlow } from 'imapflow';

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
 * labels gmail gives it. Only the subject and the sender name are read. A
 * mail gmail filed as spam is not in All Mail: finding one there fails the
 * read, naming it. The connection opens on the first read; `closeReader`
 * ends it.
 */
export function gmailMailReader(gmailAccount: GmailAccount) {
	let openedAccount: Promise<OpenedAccount> | undefined;

	async function readMailsTo(address: string): Promise<SentMailCell[]> {
		// A failed open is not kept: the next read opens the account again
		openedAccount ??= openAccount(gmailAccount).catch((openError: unknown) => {
			openedAccount = undefined;
			throw openError;
		});

		const { imapClient, allMailPath, spamPath } = await openedAccount;

		const deliveredMails = await readMailsIn(
			imapClient,
			allMailPath,
			address,
		);

		if (deliveredMails.length > 0) {
			return deliveredMails;
		}

		const spamMails = await readMailsIn(imapClient, spamPath, address);

		if (spamMails.length > 0) {
			throw new Error(
				`gmail filed the mails to ${JSON.stringify(address)} as spam: `
				+ `${JSON.stringify(spamMails)}`,
			);
		}

		return [];
	}

	async function closeReader() {
		if (openedAccount === undefined) {
			return;
		}

		const { imapClient } = await openedAccount;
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

type OpenedAccount = {
	imapClient: ImapFlow;
	allMailPath: string;
	spamPath: string;
};

async function openAccount(
	gmailAccount: GmailAccount,
): Promise<OpenedAccount> {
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

	// Their names follow the account's language, their special uses do not.
	const listedMailboxes = await imapClient.list();

	const pathOfSpecialUse = (specialUse: string) => {
		const foundMailbox = listedMailboxes.find((listedMailbox) => {
			return listedMailbox.specialUse === specialUse;
		});

		if (foundMailbox === undefined) {
			throw new Error(
				`gmail lists no ${JSON.stringify(specialUse)} mailbox among `
				+ `${JSON.stringify(listedMailboxes.map(({ path }) => path))}:`
				+ ' tick "Show in IMAP" for it in the label settings',
			);
		}

		return foundMailbox.path;
	};

	return {
		imapClient,
		allMailPath: pathOfSpecialUse('\\All'),
		spamPath: pathOfSpecialUse('\\Junk'),
	};
}

// The mailbox is selected again on each read: a mailbox kept selected went on
// answering from the view it had when selected, without the mails gmail filed
// since (the first gmail run of 2026-12-15 waited 45 s for mails sent at once).
async function readMailsIn(
	imapClient: ImapFlow,
	mailboxPath: string,
	address: string,
): Promise<SentMailCell[]> {
	const mailboxLock = await imapClient.getMailboxLock(mailboxPath);

	try {
		const messageUids = await imapClient.search(
			{ to: address },
			{ uid: true },
		);

		if (!Array.isArray(messageUids)) {
			throw new Error(
				`gmail answered the search for ${JSON.stringify(address)} in `
				+ `${JSON.stringify(mailboxPath)} with `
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
			const senderName = envelope?.from?.[0]?.name;

			if (envelope?.subject === undefined) {
				throw new Error(
					`gmail holds mail ${JSON.stringify(uid)} to `
					+ `${JSON.stringify(address)} without a subject`,
				);
			}

			if (senderName === undefined) {
				throw new Error(
					`gmail holds mail ${JSON.stringify(uid)} to `
					+ `${JSON.stringify(address)} without a sender name`,
				);
			}

			return { subject: envelope.subject, from: senderName };
		});
	}
	finally {
		mailboxLock.release();
	}
}
