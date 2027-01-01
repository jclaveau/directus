import { freePortOfWorker } from '@utils/free-port-of-worker';
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import {
	createServer,
	type IncomingMessage,
	type Server,
	type ServerResponse,
} from 'node:http';

export type IdentityProfile = { sub: string } & Record<string, unknown>;

/** The client a provider knows: what a token request must name. */
export type RegisteredClient = {
	client_id: string;
	client_secret: string;
	redirect_uris: string[];
};

type PendingCode = {
	profile: IdentityProfile;
	/** 454 A: what `/userinfo` answers in place of the profile */
	userInfo: IdentityProfile | null;
	/** 466 A: the `token_type` `/token` answers */
	tokenType: string;
	nonce: string | null;
	redirectUri: string | null;
	/** 4 A: a `max_age` asks the login's time, as a compliant provider sends */
	asksLoginTime: boolean;
	loginAge: number;
};

const SIGNING_KEY_ID = 'sso-mock-key';

/**
 * An identity provider answering the code flow on its own port: `/authorize`
 * hands the next login's profile a code, `/token` trades it (and refresh
 * tokens), `/userinfo` answers the profile, or `nextUserInfo` once set for the
 * next login, to a `Bearer` access token only, whatever `nextTokenType` the
 * login's `/token` answered (466 A). With `signsIdToken`, it is an
 * OpenID issuer too: discovery, JWKS, and an RS256 `id_token` on the code grant.
 *
 * A subject's refresh tokens are `<sub>-refresh-<n>`, n counting the ones it
 * was given.
 *
 * `/token` refuses a client the way a provider does: a `client_id` it does not
 * know or a wrong `client_secret` gets 400 `invalid_client`, a `redirect_uri`
 * other than the code's or outside `redirect_uris` gets 400 `invalid_grant`.
 */
export class MockIdentityProvider {
	issuerUrl = '';
	nextProfile: IdentityProfile | null = null;
	/** 454 A: the next login's `/userinfo` answer, its profile when null */
	nextUserInfo: IdentityProfile | null = null;
	/** 466 A: the next login's `token_type` */
	nextTokenType = 'Bearer';
	/** The seconds since the next login's person logged in here */
	nextLoginAge = 0;
	/**
	 * 92 A: the `error` the next `/authorize` sends back in place of a code, as
	 * a provider asked no screen answers `login_required`
	 */
	nextAuthorizeError: string | null = null;
	registeredClient: RegisteredClient;

	private readonly httpServer: Server;
	private readonly signingKey: KeyObject;
	private readonly publicJwk: Record<string, unknown>;
	private readonly pendingCodes = new Map<string, PendingCode>();
	private readonly userInfoByAccessToken = new Map<string, IdentityProfile>();
	private readonly profileByRefreshToken = new Map<string, IdentityProfile>();
	private readonly refreshCountBySubject = new Map<string, number>();
	private issuedCodeCount = 0;

	constructor(
		registeredClient: RegisteredClient,
		private readonly signsIdToken: boolean,
	) {
		this.registeredClient = registeredClient;

		const { privateKey, publicKey } = generateKeyPairSync('rsa', {
			modulusLength: 2048,
		});

		this.signingKey = privateKey;

		this.publicJwk = {
			...publicKey.export({ format: 'jwk' }),
			kid: SIGNING_KEY_ID,
			alg: 'RS256',
			use: 'sig',
		};

		this.httpServer = createServer((incoming, outgoing) => {
			this.answer(incoming, outgoing).catch((error: unknown) => {
				outgoing.writeHead(500).end(String(error));
			});
		});
	}

	async start() {
		const freePort = await freePortOfWorker();

		await new Promise<void>((resolve) => {
			this.httpServer.listen(freePort, '127.0.0.1', resolve);
		});

		this.issuerUrl = `http://127.0.0.1:${freePort}`;
	}

	stop() {
		return new Promise<void>((resolve) => {
			this.httpServer.close(() => resolve());
		});
	}

	private async answer(incoming: IncomingMessage, outgoing: ServerResponse) {
		const requestUrl = new URL(incoming.url ?? '/', this.issuerUrl);

		switch (requestUrl.pathname) {
			case '/.well-known/openid-configuration':
				return sendJson(outgoing, this.discoveryDocument());
			case '/jwks':
				return sendJson(outgoing, { keys: [this.publicJwk] });
			case '/authorize':
				return this.authorize(requestUrl, outgoing);
			case '/token':
				return this.grantTokens(incoming, await readForm(incoming), outgoing);
			case '/userinfo':
				return this.sendUserInfo(incoming, outgoing);
			default:
				outgoing.writeHead(404).end();
		}
	}

	private discoveryDocument() {
		return {
			issuer: this.issuerUrl,
			authorization_endpoint: `${this.issuerUrl}/authorize`,
			token_endpoint: `${this.issuerUrl}/token`,
			userinfo_endpoint: `${this.issuerUrl}/userinfo`,
			jwks_uri: `${this.issuerUrl}/jwks`,
			response_types_supported: ['code'],
			subject_types_supported: ['public'],
			id_token_signing_alg_values_supported: ['RS256'],
		};
	}

	private authorize(requestUrl: URL, outgoing: ServerResponse) {
		if (this.nextAuthorizeError !== null) {
			const refusedCallbackUrl = new URL(
				requestUrl.searchParams.get('redirect_uri') ?? '',
			);

			refusedCallbackUrl.searchParams.set('error', this.nextAuthorizeError);

			refusedCallbackUrl.searchParams.set(
				'state',
				requestUrl.searchParams.get('state') ?? '',
			);

			outgoing.writeHead(302, { Location: refusedCallbackUrl.toString() }).end();
			return;
		}

		if (this.nextProfile === null) {
			outgoing.writeHead(400).end('no profile for this login');
			return;
		}

		this.issuedCodeCount += 1;

		const issuedCode = `code-${this.issuedCodeCount}`;

		this.pendingCodes.set(issuedCode, {
			profile: this.nextProfile,
			userInfo: this.nextUserInfo,
			tokenType: this.nextTokenType,
			nonce: requestUrl.searchParams.get('nonce'),
			redirectUri: requestUrl.searchParams.get('redirect_uri'),
			asksLoginTime: requestUrl.searchParams.has('max_age'),
			loginAge: this.nextLoginAge,
		});

		const callbackUrl = new URL(
			requestUrl.searchParams.get('redirect_uri') ?? '',
		);

		callbackUrl.searchParams.set('code', issuedCode);

		callbackUrl.searchParams.set(
			'state',
			requestUrl.searchParams.get('state') ?? '',
		);

		outgoing.writeHead(302, { Location: callbackUrl.toString() }).end();
	}

	private grantTokens(
		incoming: IncomingMessage,
		form: URLSearchParams,
		outgoing: ServerResponse,
	) {
		const clientRefusal = this.refuseClient(incoming, form);

		if (clientRefusal !== null) {
			return sendJson(outgoing, {
				error: 'invalid_client',
				error_description: clientRefusal,
			}, 400);
		}

		if (form.get('grant_type') === 'refresh_token') {
			const refreshedProfile = this.profileByRefreshToken.get(
				form.get('refresh_token') ?? '',
			);

			if (refreshedProfile === undefined) {
				return sendJson(outgoing, { error: 'invalid_grant' }, 400);
			}

			return sendJson(
				outgoing,
				this.issueTokens(refreshedProfile, refreshedProfile, 'Bearer'),
			);
		}

		const pendingCode = this.pendingCodes.get(form.get('code') ?? '');

		if (pendingCode === undefined) {
			return sendJson(outgoing, { error: 'invalid_grant' }, 400);
		}

		this.pendingCodes.delete(form.get('code')!);

		const tradedRedirectUri = form.get('redirect_uri') ?? '';

		if (
			tradedRedirectUri !== pendingCode.redirectUri
			|| !this.registeredClient.redirect_uris.includes(tradedRedirectUri)
		) {
			return sendJson(outgoing, {
				error: 'invalid_grant',
				error_description: 'Redirect URI does not match',
			}, 400);
		}

		const issuedTokens: Record<string, unknown> = this.issueTokens(
			pendingCode.profile,
			pendingCode.userInfo ?? pendingCode.profile,
			pendingCode.tokenType,
		);

		if (this.signsIdToken) {
			issuedTokens['id_token'] = this.signIdToken(pendingCode);
		}

		return sendJson(outgoing, issuedTokens);
	}

	// HTTP Basic (client_secret_basic, openid-client's default), else the form.
	private refuseClient(incoming: IncomingMessage, form: URLSearchParams) {
		const basicCredentials = /^Basic (.+)$/.exec(
			incoming.headers.authorization ?? '',
		);

		// The form is decoded already; Basic url-encodes each half (RFC 6749 2.3.1)
		const [clientId, clientSecret] = basicCredentials === null
			? [form.get('client_id') ?? '', form.get('client_secret') ?? '']
			: Buffer.from(basicCredentials[1]!, 'base64')
				.toString()
				.split(':')
				.map((credential) => decodeURIComponent(credential));

		if (clientId !== this.registeredClient.client_id) {
			return 'Unknown client';
		}

		if (clientSecret !== this.registeredClient.client_secret) {
			return 'Client authentication failed';
		}

		return null;
	}

	private issueTokens(
		profile: IdentityProfile,
		userInfo: IdentityProfile,
		tokenType: string,
	) {
		const refreshCount = (this.refreshCountBySubject.get(profile.sub) ?? 0) + 1;
		const refreshToken = `${profile.sub}-refresh-${refreshCount}`;
		const accessToken = `${profile.sub}-access-${refreshCount}`;

		this.refreshCountBySubject.set(profile.sub, refreshCount);
		this.profileByRefreshToken.set(refreshToken, profile);
		this.userInfoByAccessToken.set(accessToken, userInfo);

		return {
			access_token: accessToken,
			token_type: tokenType,
			expires_in: 300,
			refresh_token: refreshToken,
		};
	}

	private signIdToken(
		{ profile, nonce, asksLoginTime, loginAge }: PendingCode,
	) {
		const issuedAt = Math.floor(Date.now() / 1000);

		const header = toBase64Url({
			alg: 'RS256',
			typ: 'JWT',
			kid: SIGNING_KEY_ID,
		});

		const claims = toBase64Url({
			iss: this.issuerUrl,
			aud: this.registeredClient.client_id,
			sub: profile.sub,
			nonce,
			iat: issuedAt,
			exp: issuedAt + 300,
			...asksLoginTime && { auth_time: issuedAt - loginAge },
		});

		return `${header}.${claims}.${
			sign('sha256', Buffer.from(`${header}.${claims}`), this.signingKey)
				.toString('base64url')
		}`;
	}

	private sendUserInfo(incoming: IncomingMessage, outgoing: ServerResponse) {
		const bearerToken = /^Bearer (.+)$/.exec(
			incoming.headers.authorization ?? '',
		)?.[1];

		const knownUserInfo = bearerToken === undefined
			? undefined
			: this.userInfoByAccessToken.get(bearerToken);

		if (knownUserInfo === undefined) {
			return sendJson(outgoing, { error: 'invalid_token' }, 401);
		}

		return sendJson(outgoing, knownUserInfo);
	}
}

function toBase64Url(value: object) {
	return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function sendJson(outgoing: ServerResponse, body: object, statusCode = 200) {
	outgoing
		.writeHead(statusCode, { 'Content-Type': 'application/json' })
		.end(JSON.stringify(body));
}

async function readForm(incoming: IncomingMessage) {
	const chunks: Buffer[] = [];

	for await (const chunk of incoming) {
		chunks.push(chunk as Buffer);
	}

	return new URLSearchParams(Buffer.concat(chunks).toString());
}
