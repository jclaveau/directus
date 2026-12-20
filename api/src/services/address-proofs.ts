import { useEnv } from '@directus/env';
import {
	ForbiddenError,
	InvalidCredentialsError,
	InvalidPayloadError,
	ServiceUnavailableError,
} from '@directus/errors';
import type {
	AbstractServiceOptions,
	Accountability,
	ActionEventParams,
	MutationOptions,
	SchemaOverview,
} from '@directus/types';
import type { Knex } from 'knex';
import { listAccountProviders } from '../auth/utils/account-logins.js';
import { AccountLoginRequiredError } from '../auth/utils/address-errors.js';
import {
	spendAccountAttempt,
} from '../auth/utils/account-attempts-limiter.js';
import {
	type AddressProof,
	readAddressVerification,
	readAddressProof,
	signAddressVerification,
} from '../auth/utils/address-tokens.js';
import {
	recordClaimAndCreateHeldAddressError,
	createHeldAddressError,
	joinProofIdentity,
	releaseAddress,
	writeProvenAddress,
} from '../auth/utils/proven-addresses.js';
import { refuseStaleReauthentication } from '../auth/utils/reauthentication.js';
import {
	EMAILS_COLLECTION,
	fetchEmailByAddress,
	isAddressProven,
	lockEmailByAddress,
} from '../auth/utils/user-emails.js';
import { MAIL_LINK_IDENTITY_KIND } from '../auth/utils/user-identities.js';
import getDatabase from '../database/index.js';
import { useLogger } from '../logger/index.js';
import { transactionHoldingActions } from '../utils/transaction-holding-actions.js';
import { Url } from '../utils/url.js';
import {
	isUrlAllowedOrUserPage,
	toUserPageUrl,
} from '../utils/user-page-url.js';
import {
	AUTH_EVENTS_COLLECTION,
	type AuthEventRequester,
	recordAuthEvents,
} from './auth-events.js';
import { AuthenticationService } from './authentication.js';
import { emitActionEvents } from './items.js';
import { MailService } from './mail/index.js';
import { readMailLanguage, readTemplateLanguage } from './mail/language.js';
import {
	AddressVerifiedOnThisAccountError,
	AddressVerifiedOnOtherAccountError,
	refuseInvalidEmails,
} from './user-emails.js';
import { readAddressRegistrationOrRefuse, UsersService } from './users.js';

/**
 * The addresses proven by a mailed link or an SSO login: what adds them to an
 * account, verifies them there, or takes them back from another one.
 */
export class AddressProofsService {
	knex: Knex;
	schema: SchemaOverview;
	accountability: Accountability | null;

	constructor(options: AbstractServiceOptions) {
		this.knex = options.knex ?? getDatabase();
		this.schema = options.schema;
		this.accountability = options.accountability ?? null;
	}

	/**
	 * 179.1 A: mails a link to the address and writes no row, the click does.
	 * An address the account holds unverified gets its link again.
	 *
	 * @throws ReauthenticationRequiredError on an address new to the session's
	 * own account
	 * @throws AddressVerifiedOnThisAccountError on an address verified already
	 * @throws AddressVerifiedOnOtherAccountError on one verified by another account
	 * @throws HitRateLimitError past the account's mail budget
	 * @throws ServiceUnavailableError when the mail is not sent
	 */
	async mailAddressVerification(
		userId: string,
		address: string,
		verificationUrl: string | null,
	): Promise<void> {
		refuseUnlistedVerificationUrl(verificationUrl);
		refuseInvalidEmails([address]);

		const addressRow = await fetchEmailByAddress(this.knex, address);

		const isProvenAddress = addressRow !== undefined
			&& await isAddressProven(this.knex, addressRow.id);

		// Mailing its link again gives the account nothing new
		const isOwnUnverifiedAddress = addressRow?.user === userId
			&& !isProvenAddress;

		if (!isOwnUnverifiedAddress) {
			await refuseStaleReauthentication(
				this.knex,
				this.accountability,
				[userId],
			);
		}

		// 312 A: a held address spends too, or the 400 lists who has an account
		await spendAccountAttempt(
			{ knex: this.knex, schema: this.schema },
			'address-mail',
			userId,
		);

		if (isProvenAddress) {
			const HeldEmailError = addressRow.user === userId
				? AddressVerifiedOnThisAccountError
				: AddressVerifiedOnOtherAccountError;

			throw new HeldEmailError({
				collection: EMAILS_COLLECTION,
				field: 'address',
				value: address,
			});
		}

		const token = signAddressVerification({ user: userId, address, flow: 'add' });

		const mailedUrl = verificationUrl === null
			? toUserPageUrl('USER_VERIFY_EMAIL_URL')
			: new Url(verificationUrl);

		const mailLanguage = await readTemplateLanguage(
			'address-verification',
			await readMailLanguage(this.knex, userId),
		);

		try {
			await new MailService({
				schema: this.schema,
				knex: this.knex,
				accountability: null,
			}).send({
				to: address,
				subject: {
					en: 'Verify your email address',
					fr: 'Vérifiez votre adresse e-mail',
				}[mailLanguage],
				template: {
					name: 'address-verification',
					language: mailLanguage,
					data: { url: mailedUrl.setQuery('token', token).toString() },
				},
			});
		}
		catch (mailError) {
			useLogger().error(mailError, 'Could not send address verification mail');

			// 151 A: a lost mail is told, the link is the only way on
			throw new ServiceUnavailableError({
				service: 'email',
				reason: 'Could not send the verification mail',
			});
		}
	}

	/**
	 * 185 A: a mailed link verifies the address for someone who also holds the
	 * account. Clicking twice succeeds twice (180.1 A).
	 *
	 * @throws AccountLoginRequiredError without the account's session or password
	 * @throws InvalidPayloadError on an address removed since the mail (180.2 A)
	 * @throws AddressOnOtherAccountError on an address another account holds
	 */
	async verifyAddress(token: string, password: string | null): Promise<void> {
		const { user, address, flow, mailedAt } = readAddressVerification(token);

		await this.refuseForeignAccount(user, password);

		const addressRow = await fetchEmailByAddress(this.knex, address);

		if (addressRow !== undefined && addressRow.user !== user) {
			if (flow === 'sign-up'
				|| await isAddressProven(this.knex, addressRow.id)) {
				throw await createHeldAddressError(this, addressRow);
			}

			await this.refuseRemovedAddress(user, address, mailedAt);

			// 193 A: a password, not a session, proved the account: no session is
			// left to take the address back, so this link takes it back
			if (this.accountability?.user !== user) {
				await this.writeTakeBack(user, address);
				return;
			}

			throw await recordClaimAndCreateHeldAddressError(
				{
					knex: this.knex,
					schema: this.schema,
					requester: this.toRequester(user),
				},
				addressRow,
				{ takeBackTo: user, canRegister: false },
			);
		}

		if (addressRow === undefined) {
			await this.refuseRemovedAddress(user, address, mailedAt);

			if (flow === 'sign-up') {
				throw new InvalidPayloadError({ reason: 'Invalid verification code' });
			}
		}

		const heldActionEvents: ActionEventParams[] = [];

		// 180.1 A: a second click finds the mail-link identity the first wrote
		await transactionHoldingActions(this.knex, heldActionEvents, async (trx) => {
			const trxContext = {
				knex: trx,
				schema: this.schema,
				requester: this.toRequester(user),
				bypassEmitAction: (actionEvent: ActionEventParams) => {
					heldActionEvents.push(actionEvent);
				},
			};

			await writeProvenAddress(
				trxContext,
				user,
				address,
				MAIL_LINK_IDENTITY_KIND,
			);

			await activateRegisteredUser(trxContext, user);
		});

		await emitActionEvents(heldActionEvents, {});
	}

	/**
	 * 173.1 A: the owner of the account holding the address logs in to it. The
	 * address turns verified, the SSO identity that proved it joins.
	 *
	 * @throws AccountLoginRequiredError without the account's session or password
	 * @throws InvalidCredentialsError on a wrong password, its session open or not
	 * @throws InvalidPayloadError when no account holds the address any more
	 */
	async verifyProvenAddress(proof: string, password: string | null): Promise<void> {
		const { address, identity } = readAddressProof(proof);
		const addressRow = await fetchEmailByAddress(this.knex, address);

		if (addressRow === undefined) {
			throw new InvalidPayloadError({
				reason: `No account holds ${JSON.stringify(address)} any more`,
			});
		}

		await this.refuseForeignAccount(addressRow.user, password);

		if (password === null) {
			await refuseStaleReauthentication(
				this.knex,
				this.accountability,
				[addressRow.user],
			);
		}
		// A session of the account got past `refuseForeignAccount` without it
		else if (this.accountability?.user === addressRow.user) {
			await new AuthenticationService({ knex: this.knex, schema: this.schema })
				.verifyPassword(addressRow.user, password);
		}

		const heldActionEvents: ActionEventParams[] = [];

		await transactionHoldingActions(this.knex, heldActionEvents, async (trx) => {
			const trxContext = {
				knex: trx,
				schema: this.schema,
				requester: this.toRequester(addressRow.user),
				bypassEmitAction: (actionEvent: ActionEventParams) => {
					heldActionEvents.push(actionEvent);
				},
			};

			const addressId = await writeProvenAddress(
				trxContext,
				addressRow.user,
				address,
				identity?.kind ?? MAIL_LINK_IDENTITY_KIND,
			);

			await activateRegisteredUser(trxContext, addressRow.user);

			if (identity === undefined) {
				return;
			}

			await joinProofIdentity(
				trxContext,
				addressRow.user,
				identity,
				addressId,
			);

			await recordAuthEvents(trxContext, [{
				event: 'identity_link',
				address,
				to_user: addressRow.user,
			}]);
		});

		await emitActionEvents(heldActionEvents, {});
	}

	/**
	 * 173.1 A, 187 A: a new account for the one who proved the address. An
	 * account holding it unverified loses it.
	 *
	 * @throws ForbiddenError when public registration is closed
	 * @throws InvalidPayloadError without a password nor an SSO identity
	 * @throws AddressOnOtherAccountError when the address was verified since
	 */
	async registerProvenAddress(
		proof: string,
		password: string | null,
		requesterIp: string | null = null,
	): Promise<string> {
		const { address, identity, canRegister } = readAddressProof(proof);

		if (!canRegister) {
			throw new ForbiddenError({ reason: 'Invalid payload' });
		}

		const registerProvider = identity?.kind.toUpperCase() ?? 'EMAIL';

		const settings = await readAddressRegistrationOrRefuse(
			this,
			address,
			useEnv()[`AUTH_${registerProvider}_ALLOW_PUBLIC_REGISTRATION`],
		);

		if (identity === undefined && password === null) {
			throw new InvalidPayloadError({
				reason: 'A new account without an external provider needs a "password"',
			});
		}

		const heldActionEvents: ActionEventParams[] = [];

		const registerAccount = async (trx: Knex) => {
			const trxContext = {
				knex: trx,
				schema: this.schema,
				bypassEmitAction: (actionEvent: ActionEventParams) => {
					heldActionEvents.push(actionEvent);
				},
			};

			const addressRow = await lockEmailByAddress(trx, address);

			if (addressRow !== undefined
				&& await isAddressProven(trx, addressRow.id)) {
				throw await createHeldAddressError(trxContext, addressRow);
			}

			if (addressRow !== undefined) {
				await releaseAddress(trxContext, addressRow);
			}

			const createdId = await new UsersService(trxContext).createOne({
				role: settings.public_registration_role,
				status: 'active',
				...identity?.account,
				...password !== null && { password },
				emails: [{ address, contact: true }],
			}, { bypassEmitAction: trxContext.bypassEmitAction }) as string;

			const writeContext = {
				...trxContext,
				requester: { user: createdId, ip: requesterIp },
			};

			const addressId = await writeProvenAddress(
				writeContext,
				createdId,
				address,
				identity?.kind ?? MAIL_LINK_IDENTITY_KIND,
			);

			if (identity !== undefined) {
				await joinProofIdentity(trxContext, createdId, identity, addressId);
			}

			await recordAuthEvents(writeContext, [
				{ event: 'address_register', address, to_user: createdId },
				...addressRow === undefined
					? []
					: [{
						event: 'address_take_back' as const,
						address,
						from_user: addressRow.user,
						to_user: createdId,
					}],
			]);

			return createdId;
		};

		const registeredId = await transactionHoldingActions(
			this.knex,
			heldActionEvents,
			registerAccount,
		);

		await emitActionEvents(heldActionEvents, {});

		return registeredId;
	}

	/**
	 * 173.1 A: the address a link or an add of the session's account proved
	 * leaves the account holding it unverified.
	 *
	 * @throws ForbiddenError on a proof another account asked
	 * @throws ReauthenticationRequiredError
	 * @throws AddressOnOtherAccountError when the address was verified since
	 */
	async takeBackUnverifiedAddress(proof: string): Promise<void> {
		const { address, identity, takeBackTo } = readAddressProof(proof);

		if (takeBackTo === undefined || this.accountability?.user !== takeBackTo) {
			throw new ForbiddenError({
				reason: `Another account asked to add ${JSON.stringify(address)}`,
			});
		}

		await refuseStaleReauthentication(this.knex, this.accountability, [takeBackTo]);
		await this.writeTakeBack(takeBackTo, address, identity);
	}

	/**
	 * The address leaves the account holding it unverified for `takeBackTo`.
	 *
	 * @throws AddressOnOtherAccountError when the address was verified since
	 */
	private async writeTakeBack(
		takeBackTo: string,
		address: string,
		identity?: AddressProof['identity'],
	): Promise<void> {
		const heldActionEvents: ActionEventParams[] = [];

		await transactionHoldingActions(this.knex, heldActionEvents, async (trx) => {
			const trxContext = {
				knex: trx,
				schema: this.schema,
				requester: this.toRequester(takeBackTo),
				bypassEmitAction: (actionEvent: ActionEventParams) => {
					heldActionEvents.push(actionEvent);
				},
			};

			const addressRow = await lockEmailByAddress(trx, address);

			const isHeldElsewhere = addressRow !== undefined
				&& addressRow.user !== takeBackTo;

			if (isHeldElsewhere && await isAddressProven(trx, addressRow.id)) {
				throw await createHeldAddressError(trxContext, addressRow);
			}

			if (isHeldElsewhere) {
				await releaseAddress(trxContext, addressRow);

				await recordAuthEvents(trxContext, [{
					event: 'address_take_back',
					address,
					from_user: addressRow.user,
					to_user: takeBackTo,
				}]);
			}

			const addressId = await writeProvenAddress(
				trxContext,
				takeBackTo,
				address,
				identity?.kind ?? MAIL_LINK_IDENTITY_KIND,
			);

			if (identity !== undefined) {
				await joinProofIdentity(trxContext, takeBackTo, identity, addressId);
			}
		});

		await emitActionEvents(heldActionEvents, {});
	}

	/** 302 B: the account the request proved, from the request's address */
	private toRequester(userId: string): AuthEventRequester {
		return { user: userId, ip: this.accountability?.ip ?? null };
	}

	/**
	 * The request holds the account: its session's, or sends its password.
	 *
	 * @throws AccountLoginRequiredError naming the account's providers
	 * @throws InvalidCredentialsError on a wrong password or a suspended account
	 */
	private async refuseForeignAccount(
		userId: string,
		password: string | null,
	): Promise<void> {
		if (this.accountability?.user === userId) {
			return;
		}

		if (password === null) {
			throw new AccountLoginRequiredError({
				providers: await listAccountProviders(this.knex, userId),
			});
		}

		const accountRow: { status: string } | undefined = await this.knex
			.select('status')
			.from('directus_users')
			.where('id', userId)
			.first();

		// A registered account waits for this very link to turn active
		if (!['active', 'unverified'].includes(accountRow?.status ?? '')) {
			throw new InvalidCredentialsError();
		}

		await new AuthenticationService({ knex: this.knex, schema: this.schema })
			.verifyPassword(userId, password);
	}

	private async refuseRemovedAddress(
		userId: string,
		address: string,
		mailedAt: Date,
	): Promise<void> {
		const removedSince = await this.knex
			.select('id')
			.from(AUTH_EVENTS_COLLECTION)
			.where({ event: 'address_remove', from_user: userId })
			.andWhere('date', '>', mailedAt)
			.whereRaw('LOWER(??) = LOWER(?)', ['address', address])
			.first();

		if (removedSince !== undefined) {
			throw new InvalidPayloadError({
				reason: `${JSON.stringify(address)} was removed from your account`
					+ ' after this mail was sent. Add it again to get a new link',
			});
		}
	}
}

/** Point 132 A: a mail links only to a front-end url the admin listed */
function refuseUnlistedVerificationUrl(verificationUrl: string | null): void {
	if (
		verificationUrl !== null
		&& isUrlAllowedOrUserPage(
			verificationUrl,
			useEnv()['USER_IDENTITY_VERIFY_URL_ALLOW_LIST'],
			'USER_VERIFY_EMAIL_URL',
		) === false
	) {
		throw new InvalidPayloadError({
			reason: `URL ${JSON.stringify(verificationUrl)} can't be used to`
				+ ' verify addresses',
		});
	}
}

/** `public_registration_verify_email`: the account waited for its link */
async function activateRegisteredUser(
	trxContext: {
		knex: Knex;
		schema: SchemaOverview;
		bypassEmitAction: MutationOptions['bypassEmitAction'];
	},
	userId: string,
): Promise<void> {
	const unverifiedUser = await trxContext.knex
		.select('id')
		.from('directus_users')
		.where({ id: userId, status: 'unverified' })
		.first();

	if (unverifiedUser !== undefined) {
		await new UsersService(trxContext).updateOne(
			userId,
			{ status: 'active' },
			{ bypassEmitAction: trxContext.bypassEmitAction },
		);
	}
}
