import { expect } from 'vitest';

/** The mailpit service of docker-compose.yml, which the instances mail to */
export const MAILPIT_API_URL = 'http://127.0.0.1:8883/api/v1';

export type SentMailCell = {
	subject: string;
	/** The name the mail is sent under */
	from?: string;
	/** The mail's whole text, its whitespace runs read as one space */
	text?: string;
	/** The path its button links to, its query left out; null for none */
	link?: string | null;
	/** The logins the token of its link lists, for the page it opens */
	otherLogins?: unknown[];
	/** Whether it also offers a page opening a new account */
	newAccountLink?: boolean;
	/** The file names of the parts it shows inline, as its logo */
	inlineFiles?: string[];
};

/** Where a feature reads the mails its instance sent */
export type MailReader = {
	readMailsTo: (address: string) => Promise<SentMailCell[]>;
	/** How long a mail may take to reach the reader */
	deliveryTimeoutMs: number;
	pollIntervalMs: number;
};

type MailpitSearch = {
	messages: { ID: string; Subject: string }[];
};

type MailpitMessage = {
	From: { Name: string };
	Subject: string;
	Text: string;
	HTML: string;
	Inline: { FileName: string }[];
};

const BUTTON_HREF_PATTERN
	= /class=["'][^"']*\bbutton\b[^"']*["'][^>]*?href=(["'])(.*?)\1/;

function readButtonUrl(mailHtml: string): URL | null {
	const buttonHref = BUTTON_HREF_PATTERN.exec(mailHtml)?.[2];

	return buttonHref === undefined
		? null
		: new URL(buttonHref.replaceAll('&amp;', '&'));
}

function readOtherLogins(buttonUrl: URL | null): unknown[] {
	const tokenPayload = buttonUrl?.searchParams.get('token')?.split('.')[1];

	return tokenPayload === undefined
		? []
		: JSON.parse(Buffer.from(tokenPayload, 'base64url').toString())
			.otherLogins ?? [];
}

/**
 * The mails mailpit holds for an address, oldest first. A mail is sent
 * without being awaited, so a step polls for it.
 */
export async function readMailsTo(address: string): Promise<SentMailCell[]> {
	const searchResponse = await fetch(
		`${MAILPIT_API_URL}/search?query=${encodeURIComponent(`to:"${address}"`)}`,
	);

	if (!searchResponse.ok) {
		throw new Error(
			`mailpit answered the search for ${JSON.stringify(address)} with `
			+ `${JSON.stringify(searchResponse.status)}`,
		);
	}

	const { messages } = await searchResponse.json() as MailpitSearch;

	const readMails = await Promise.all(messages.map(async ({ ID }) => {
		const messageResponse = await fetch(`${MAILPIT_API_URL}/message/${ID}`);

		if (!messageResponse.ok) {
			throw new Error(
				`mailpit answered the read of mail ${JSON.stringify(ID)} with `
				+ `${JSON.stringify(messageResponse.status)}`,
			);
		}

		const mailMessage = await messageResponse.json() as MailpitMessage;

		const buttonUrl = readButtonUrl(mailMessage.HTML);

		return {
			subject: mailMessage.Subject,
			from: mailMessage.From.Name,
			text: mailMessage.Text.replaceAll(/\s+/g, ' ').trim(),
			link: buttonUrl?.pathname ?? null,
			otherLogins: readOtherLogins(buttonUrl),
			newAccountLink: /[?&](?:amp;)?proof=/.test(mailMessage.HTML),
			inlineFiles: mailMessage.Inline.map(({ FileName }) => FileName),
		};
	}));

	return readMails.reverse();
}

export const MAILPIT_READER: MailReader = {
	readMailsTo,
	deliveryTimeoutMs: 10_000,
	pollIntervalMs: 250,
};

/**
 * `And these mails were sent:` — each row's address got a mail with the
 * row's subject, sent under the row's `from` name and with its text equal to
 * the row's `text` when the row gives them, the whitespace runs of both texts
 * read as one space (ruling 8 A).
 */
export async function expectMailsSent(
	sentMails: { to: string; mail: SentMailCell }[],
	mailReader = MAILPIT_READER,
) {
	for (const { to, mail } of sentMails) {
		await expect.poll(() => mailReader.readMailsTo(to), {
			timeout: mailReader.deliveryTimeoutMs,
			interval: mailReader.pollIntervalMs,
		})
			.toContainEqual(expect.objectContaining(mail.text === undefined
				? mail
				: { ...mail, text: mail.text.replaceAll(/\s+/g, ' ').trim() }));
	}
}

/**
 * `And no mail was sent to:` — no row's address got a mail. A mail is sent
 * without being awaited, so a scenario states first, in `these mails were
 * sent`, a mail its instance sent after the ones this step rules out.
 */
export async function expectNoMailSent(
	unmailedAddresses: string[],
	mailReader = MAILPIT_READER,
) {
	for (const unmailedAddress of unmailedAddresses) {
		expect({
			to: unmailedAddress,
			mails: await mailReader.readMailsTo(unmailedAddress),
		}).toEqual({ to: unmailedAddress, mails: [] });
	}
}
