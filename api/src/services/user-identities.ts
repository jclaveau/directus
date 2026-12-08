import { useEnv } from '@directus/env';
import {
	createError,
	ErrorCode,
	ForbiddenError,
	HitRateLimitError,
	InvalidPayloadError,
	RecordNotUniqueError,
	ServiceUnavailableError,
} from '@directus/errors';
import type {
	AbstractServiceOptions,
	MutationOptions,
	PrimaryKey,
	UpdateGroup,
} from '@directus/types';
import { FailedValidationError } from '@directus/validation';
import Joi from 'joi';
import jwt from 'jsonwebtoken';
import type { Knex } from 'knex';
import type { StringValue } from 'ms';
import {
	EMAIL_IDENTITY_KIND,
	IDENTITIES_COLLECTION,
} from '../auth/utils/user-identities.js';
import { useLogger } from '../logger/index.js';
import { createRateLimiter, RateLimiterRes } from '../rate-limiter.js';
import type { UserIdentity } from '../types/index.js';
import {
	flushResponseCacheAfterCommit,
} from '../utils/clear-caches-after-commit.js';
import { getSecret } from '../utils/get-secret.js';
import isUrlAllowed from '../utils/is-url-allowed.js';
import { verifyJWT } from '../utils/jwt.js';
import { transaction } from '../utils/transaction.js';
import { Url } from '../utils/url.js';
import { ItemsService } from './items.js';
import { MailService } from './mail/index.js';
import { SettingsService } from './settings.js';
import { refuseStaleReauthentication } from '../auth/utils/reauthentication.js';

const env = useEnv();
const logger = useLogger();

type HeldEmailErrorExtensions = {
	collection: string;
	field: string;
	value: string;
};

/** 153 A: the account adding the address already holds it */
export const EmailHeldByThisAccountError
	= createError<HeldEmailErrorExtensions>(
		ErrorCode.RecordNotUnique,
		({ value }) => `${value} is already an address of this account.`,
		400,
	);

/** 153 A: another account holds the address */
export const EmailHeldByAnotherAccountError
	= createError<HeldEmailErrorExtensions>(
		ErrorCode.RecordNotUnique,
		({ value }) => `${value} is already linked to another account.`,
		400,
	);

/**
 * Point 20 A: a verification mail spends the account's login attempts, in the
 * `RATE_LIMITER_DURATION` window; a login's budget, never suspending.
 */
const verificationMailLimiter = createRateLimiter('RATE_LIMITER', {
	keyPrefix: 'identity-verification',
});

/**
 * Point 1 B: an account's first identity first, the one flagged `primary`,
 * else the oldest, the smaller id on a tie; `findFirstIdentity` of
 * `@directus/utils` orders identities read in memory the same way.
 */
const FIRST_IDENTITY_ORDER: { column: string; order: 'asc' | 'desc' }[] = [
	{ column: 'primary', order: 'desc' },
	{ column: 'date_created', order: 'asc' },
	{ column: 'id', order: 'asc' },
];

/** The only key of an identity its owner writes after it is added */
const PATCHABLE_IDENTITY_KEYS = ['primary'];

/**
 * Rule 15 B: the keys a write changes the account's identities by; the SSO
 * fields and a rotated refresh token flush nothing, sso-identity flushing on
 * a changed address itself. 94 A: `verified` decides `verified_email`.
 */
const FLUSHING_IDENTITY_KEYS = ['kind', 'value', 'primary', 'user', 'verified'];

/**
 * Point 132 A: a mail links to a front-end `verification_url` only when
 * USER_IDENTITY_VERIFY_URL_ALLOW_LIST lists it, as USER_REGISTER_URL_ALLOW_LIST
 * does for a registration's.
 *
 * @throws InvalidPayloadError on an unlisted URL
 */
function logVerificationMailError(mailError: unknown): void {
	logger.error(mailError, `Could not send address verification mail`);
}

function refuseUnlistedVerificationUrl(verificationUrl: string | null): void {
	if (
		verificationUrl !== null
		&& isUrlAllowed(
			verificationUrl,
			env['USER_IDENTITY_VERIFY_URL_ALLOW_LIST'],
		) === false
	) {
		throw new InvalidPayloadError({
			reason: `URL ${JSON.stringify(verificationUrl)} can't be used to`
				+ ' verify identities',
		});
	}
}

/** 79 B, 88 A': the user is the aggregate of its identities */
export const IDENTITY_WRITE_FLOWS_REASON = 'Only the register, login and'
	+ ' invite flows write an identity';

/** Point 6 C: a nested or direct identity update writes `primary` only */
export function refuseUnpatchableIdentityKeys(
	identityRows: Partial<UserIdentity>[],
): void {
	for (const identityRow of identityRows) {
		const refusedKey = Object.keys(identityRow).find((identityKey) => {
			return identityKey !== 'id'
				&& !PATCHABLE_IDENTITY_KEYS.includes(identityKey);
		});

		if (refusedKey !== undefined) {
			throw new InvalidPayloadError({
				reason: `You can't change the ${JSON.stringify(refusedKey)} value manually`,
			});
		}
	}

	refuseNonBooleanPrimary(identityRows);
}

/** Point 18 A: Directus casts no type on write, a string "false" is truthy */
export function refuseNonBooleanPrimary(
	identityRows: Partial<UserIdentity>[],
): void {
	const castedRow = identityRows.find((identityRow) => {
		return identityRow.primary !== undefined
			&& typeof identityRow.primary !== 'boolean';
	});

	if (castedRow !== undefined) {
		throw new InvalidPayloadError({ reason: '"primary" must be a boolean' });
	}
}

/**
 * 101 A: an account holding identities keeps one flagged primary; flagging
 * another identity primary unflags it.
 *
 * @throws InvalidPayloadError naming the primary identity a row unflags
 */
export function refusePrimaryUnflag(
	storedRows: Pick<UserIdentity, 'id' | 'primary'>[],
	updatedRows: Partial<UserIdentity>[],
): void {
	const unflaggedRow = storedRows.find((storedRow) => {
		return storedRow.primary && updatedRows.some((updatedRow) => {
			return String(updatedRow.id) === String(storedRow.id)
				&& updatedRow.primary === false;
		});
	});

	if (unflaggedRow !== undefined) {
		throw new InvalidPayloadError({
			reason: `The identity ${JSON.stringify(unflaggedRow.id)} is the account's`
				+ ' primary identity: flag another one primary instead',
		});
	}
}

/** 102 B: an account holding several identities flags one of them */
export const UNFLAGGED_ACCOUNT_REASON = 'An account with several identities'
	+ ' flags one of them "primary"';

/** 102 B: an account flags one identity primary, never two */
export const DOUBLY_FLAGGED_REASON = 'An account flags only one of its'
	+ ' identities "primary"';

/** 102 B: the identity rows of one account flag at most one primary */
export function refuseDoublyFlaggedPrimary(
	accountRows: Partial<UserIdentity>[],
): void {
	const flaggedRows = accountRows.filter(({ primary }) => primary === true);

	if (flaggedRows.length > 1) {
		throw new InvalidPayloadError({ reason: DOUBLY_FLAGGED_REASON });
	}
}

const VERIFICATION_RECORD_KEYS = ['date_verified', 'user_verified'] as const;

/** 92 C: an unverified identity holds no record of who verified it, nor when */
export function refuseUnverifiedVerificationRecord(
	unverifiedRows: Partial<UserIdentity>[],
): void {
	for (const identityRow of unverifiedRows) {
		const recordKey = VERIFICATION_RECORD_KEYS.find((verificationKey) => {
			return identityRow[verificationKey] !== undefined
				&& identityRow[verificationKey] !== null;
		});

		if (recordKey !== undefined) {
			throw new InvalidPayloadError({
				reason: `An unverified identity holds no ${JSON.stringify(recordKey)}`,
			});
		}
	}
}

/** Point 19 A: the address is the identity's `value` */
export function refuseInvalidEmails(emailAddresses: string[]): void {
	const emailSchema = Joi.string().email()
		.required();

	for (const emailAddress of emailAddresses) {
		const { error } = emailSchema.validate(emailAddress);

		if (error) {
			throw new FailedValidationError({
				field: 'value',
				type: 'email',
				path: [],
			});
		}
	}
}

/**
 * Point 2 A: the identity rules hold for every writer of
 * `directus_user_identities`, the users endpoints, an extension or a flow.
 */
export class UserIdentitiesService extends ItemsService<UserIdentity> {
	constructor(options: AbstractServiceOptions) {
		super(IDENTITIES_COLLECTION, options);
	}

	/** Point 1 B: the identity the account is shown and mailed by */
	async readFirstIdentity(userId: string): Promise<UserIdentity | undefined> {
		return await this.knex
			.select<UserIdentity>('*')
			.from(IDENTITIES_COLLECTION)
			.where('user', userId)
			.orderBy(FIRST_IDENTITY_ORDER)
			.first();
	}

	/**
	 * Point 8 A: the address an account is mailed at, from its first identity
	 * holding one: 78 D, an identity's `email`.
	 */
	async readPasswordAddress(userId: string): Promise<string | null> {
		const identityRows: Pick<UserIdentity, 'email'>[] = await this.knex
			.select('email')
			.from(IDENTITIES_COLLECTION)
			.where('user', userId)
			.orderBy(FIRST_IDENTITY_ORDER);

		const addressRow = identityRows.find((identityRow) => identityRow.email);

		return addressRow?.email ?? null;
	}

	/**
	 * The email identity a password login is made with: a verified one, or the
	 * account's first identity whatever its `verified`. One statement reads the
	 * account's identities in the first-identity order.
	 */
	async readPasswordLoginIdentity(
		emailAddress: string,
	): Promise<UserIdentity | undefined> {
		const loweredAddress = emailAddress.toLowerCase();

		const accountRows: UserIdentity[] = await this.knex
			.select('*')
			.from(IDENTITIES_COLLECTION)
			.whereIn(
				'user',
				this.knex
					.select('user')
					.from(IDENTITIES_COLLECTION)
					.where('kind', EMAIL_IDENTITY_KIND)
					.andWhereRaw('LOWER(??) = LOWER(?)', ['value', emailAddress]),
			)
			.orderBy(FIRST_IDENTITY_ORDER);

		const emailIdentity = accountRows.find((accountRow) => {
			return accountRow.kind === EMAIL_IDENTITY_KIND
				&& accountRow.value.toLowerCase() === loweredAddress;
		});

		if (emailIdentity?.verified || emailIdentity === accountRows[0]) {
			return emailIdentity;
		}

		return undefined;
	}

	/**
	 * An address belongs to one account only, case aside.
	 *
	 * @throws RecordNotUniqueError on an address sent twice
	 * @throws EmailHeldByThisAccountError or EmailHeldByAnotherAccountError on
	 * an address an identity holds, after whose account holds it
	 */
	async checkUniqueEmails(
		emailRows: { user?: UserIdentity['user'] | undefined; value: string }[],
	): Promise<void> {
		const emailAddresses = emailRows.map((emailRow) => emailRow.value);

		const loweredAddresses = emailAddresses.map((emailAddress) => {
			return emailAddress.toLowerCase();
		});

		const duplicates = loweredAddresses.filter((value, index, array) => {
			return array.indexOf(value) !== index;
		});

		if (duplicates.length) {
			throw new RecordNotUniqueError({
				collection: IDENTITIES_COLLECTION,
				field: 'value',
				value: `[${String(duplicates)}]`,
			});
		}

		// TODO(#610): SQLite's LOWER folds ASCII only, `ÉVE@x.io` misses `éve@x.io`
		const heldRows: Pick<UserIdentity, 'user' | 'value'>[] = await this.knex
			.select('user', 'value')
			.from(IDENTITIES_COLLECTION)
			.where('kind', EMAIL_IDENTITY_KIND)
			.whereRaw(
				`LOWER(??) IN (${emailAddresses.map(() => 'LOWER(?)')})`,
				['value', ...emailAddresses],
			);

		const heldRow = heldRows[0];

		if (heldRow) {
			const addingRow = emailRows.find((emailRow) => {
				return emailRow.value.toLowerCase() === heldRow.value.toLowerCase();
			});

			const HeldEmailError = addingRow?.user === heldRow.user
				? EmailHeldByThisAccountError
				: EmailHeldByAnotherAccountError;

			throw new HeldEmailError({
				collection: IDENTITIES_COLLECTION,
				field: 'value',
				value: heldRow.value,
			});
		}
	}

	override async createMany(
		data: Partial<UserIdentity>[],
		opts: MutationOptions = {},
	): Promise<PrimaryKey[]> {
		let firstIdentityRows: Partial<UserIdentity>[] = [];

		try {
			// 79 B, 88 A': a non-admin's grant never writes an identity, nested or not
			if (this.accountability !== null
				&& this.accountability.admin !== true) {
				throw new InvalidPayloadError({ reason: IDENTITY_WRITE_FLOWS_REASON });
			}

			refuseNonBooleanPrimary(data);

			// A new row is unverified unless it says so
			refuseUnverifiedVerificationRecord(data.filter((identityRow) => {
				return identityRow.verified !== true;
			}));

			const emailRows = data
				.filter((identityRow) => identityRow.kind === EMAIL_IDENTITY_KIND)
				.map((identityRow) => {
					return { user: identityRow.user, value: identityRow.value! };
				});

			if (emailRows.length > 0) {
				refuseInvalidEmails(emailRows.map((emailRow) => emailRow.value));
				await this.checkUniqueEmails(emailRows);
			}

			firstIdentityRows = await this.readFirstIdentityRows(
				data,
				opts.createdParentKeys ?? [],
			);
		}
		catch (error: any) {
			opts.preMutationError ??= error;
		}

		// 78 D: an email identity's address is its email
		const addressedData = data.map((sentRow) => {
			// 102 B: an account's first identity is its primary one
			const identityRow = firstIdentityRows.includes(sentRow)
				? { ...sentRow, primary: true }
				: sentRow;

			// 91 A': a new row is unverified unless it says so: nothing to clear
			const stampedRow = identityRow.verified === true
				? this.stampVerification(identityRow)
				: identityRow;

			return stampedRow.kind === EMAIL_IDENTITY_KIND
				? { ...stampedRow, email: stampedRow.value ?? null }
				: stampedRow;
		});

		const writtenKeys = await super.createMany(addressedData, opts);

		// Point 3 A: `$CURRENT_USER` filter contexts read the identities untagged
		await flushResponseCacheAfterCommit(this.knex, this.cache, opts);

		return writtenKeys;
	}

	/**
	 * 102 B: the created rows each account flags one of. An account flagging
	 * none is read: holding no identity yet, its one row is flagged primary.
	 * 121 A: an account the same create inserted holds none, so is not read.
	 *
	 * @throws InvalidPayloadError naming an account flagging two rows, or an
	 * empty account given several rows none flagged
	 */
	private async readFirstIdentityRows(
		createdRows: Partial<UserIdentity>[],
		createdAccountKeys: PrimaryKey[],
	): Promise<Partial<UserIdentity>[]> {
		// a uuid names one account in any case
		const createdAccounts = createdAccountKeys.map((accountKey) => {
			return String(accountKey).toLowerCase();
		});

		const isStoredAccount = (accountKey: string) => {
			return !createdAccounts.includes(accountKey.toLowerCase());
		};

		const rowsByAccount = new Map<string, Partial<UserIdentity>[]>();

		for (const createdRow of createdRows) {
			if (createdRow.user === undefined || createdRow.user === null) {
				continue;
			}

			const accountKey = String(createdRow.user);

			rowsByAccount.set(accountKey, [
				...rowsByAccount.get(accountKey) ?? [],
				createdRow,
			]);
		}

		for (const accountRows of rowsByAccount.values()) {
			refuseDoublyFlaggedPrimary(accountRows);
		}

		const flaggedStoredAccounts = [...rowsByAccount.entries()]
			.filter(([, accountRows]) => {
				return accountRows.some(({ primary }) => primary === true);
			})
			.map(([accountKey]) => accountKey)
			.filter(isStoredAccount);

		if (flaggedStoredAccounts.length > 0) {
			const flaggedHolders: { user: string }[] = await this.knex
				.distinct('user')
				.from(IDENTITIES_COLLECTION)
				.whereIn('user', flaggedStoredAccounts)
				.where('primary', true);

			if (flaggedHolders.length > 0) {
				throw new InvalidPayloadError({ reason: DOUBLY_FLAGGED_REASON });
			}
		}

		const unflaggedAccounts = [...rowsByAccount.entries()]
			.filter(([, accountRows]) => {
				return !accountRows.some(({ primary }) => primary === true);
			})
			.map(([accountKey]) => accountKey);

		if (unflaggedAccounts.length === 0) {
			return [];
		}

		const unflaggedStoredAccounts = unflaggedAccounts.filter(isStoredAccount);

		const heldRows: { user: string }[] = unflaggedStoredAccounts.length > 0
			? await this.knex
				.distinct('user')
				.from(IDENTITIES_COLLECTION)
				.whereIn('user', unflaggedStoredAccounts)
			: [];

		// Postgres matches a uuid in any case and returns it lower-case
		const heldAccounts = heldRows.map(({ user }) => {
			return String(user).toLowerCase();
		});

		return unflaggedAccounts
			.filter((accountKey) => {
				return !heldAccounts.includes(accountKey.toLowerCase());
			})
			.map((accountKey) => {
				const [onlyRow, ...otherRows] = rowsByAccount.get(accountKey)!;

				if (otherRows.length > 0) {
					throw new InvalidPayloadError({ reason: UNFLAGGED_ACCOUNT_REASON });
				}

				return onlyRow!;
			});
	}

	override async updateGroups(
		groups: UpdateGroup<UserIdentity>[],
		opts: MutationOptions = {},
	): Promise<PrimaryKey[]> {
		for (const { data, keys } of groups) {
			try {
				// The api's own writes, with no accountability, set `verified` and
				// the SSO fields
				if (this.accountability !== null) {
					refuseUnpatchableIdentityKeys([data]);
				}

				if (data.verified === false) {
					refuseUnverifiedVerificationRecord([data]);
				}
			}
			catch (error: any) {
				opts.preMutationErrorsByKey ??= new Map();

				for (const key of keys) {
					if (!opts.preMutationErrorsByKey.has(String(key))) {
						opts.preMutationErrorsByKey.set(String(key), error);
					}
				}
			}
		}

		const stampedGroups = groups.map(({ keys, data }) => {
			return { keys, data: this.stampVerification(data) };
		});

		const writtenKeys = await super.updateGroups(stampedGroups, opts);

		// Point 3 A: `$CURRENT_USER` filter contexts read the identities untagged
		if (groups.some(({ data }) => {
			return Object.keys(data).some((identityKey) => {
				return FLUSHING_IDENTITY_KEYS.includes(identityKey);
			});
		})) {
			await flushResponseCacheAfterCommit(this.knex, this.cache, opts);
		}

		return writtenKeys;
	}

	/**
	 * 91 A': a verified write records when and by whom, unless it sends them;
	 * an unverified one clears them.
	 */
	private stampVerification(
		identityRow: Partial<UserIdentity>,
	): Partial<UserIdentity> {
		if (identityRow.verified === false) {
			return { ...identityRow, date_verified: null, user_verified: null };
		}

		if (identityRow.verified !== true) {
			return identityRow;
		}

		return {
			...identityRow,
			date_verified: identityRow.date_verified === undefined
				? new Date()
				: identityRow.date_verified,
			user_verified: identityRow.user_verified === undefined
				? this.accountability?.user ?? null
				: identityRow.user_verified,
		};
	}

	/**
	 * Rule 17 A: an identity flagged primary unflags the account's other ones,
	 * in the update's transaction, whoever writes it: the partial unique index
	 * holds one primary per account. 82 A': a flagged identity is verified,
	 * unless its account holds none, then it is the account's oldest.
	 */
	protected override async validateGroupsToUpdate(
		groups: UpdateGroup<UserIdentity>[],
		trx: Knex,
	): Promise<void> {
		const flaggedKeys = groups
			.filter(({ data }) => data.primary === true)
			.flatMap(({ keys }) => keys);

		// 101 A, 102 B: the api's own writes unflag the rows a flagged one replaces
		const unflaggedKeys = this.accountability === null
			? []
			: groups
				.filter(({ data }) => data.primary === false)
				.flatMap(({ keys }) => keys);

		if (flaggedKeys.length === 0 && unflaggedKeys.length === 0) {
			return;
		}

		type AccountRow = Pick<UserIdentity, 'id' | 'user' | 'primary' | 'verified'>;

		const accountRows: AccountRow[] = await trx
			.select('id', 'user', 'primary', 'verified')
			.from(IDENTITIES_COLLECTION)
			.whereIn(
				'user',
				trx.select('user').from(IDENTITIES_COLLECTION)
					.whereIn('id', [...flaggedKeys, ...unflaggedKeys]),
			)
			.orderBy([
				{ column: 'date_created', order: 'asc' },
				{ column: 'id', order: 'asc' },
			]);

		const flaggedIds = flaggedKeys.map(String);

		const flaggedAccounts = accountRows
			.filter((accountRow) => flaggedIds.includes(String(accountRow.id)))
			.map(({ user }) => user);

		if (new Set(flaggedAccounts).size < flaggedAccounts.length) {
			throw new InvalidPayloadError({ reason: DOUBLY_FLAGGED_REASON });
		}

		// An account flagging another row in the same write hands its flag over
		const unreplacedRows = accountRows.filter((accountRow) => {
			return !flaggedAccounts.includes(accountRow.user);
		});

		refusePrimaryUnflag(unreplacedRows, unflaggedKeys.map((unflaggedKey) => {
			return { id: String(unflaggedKey), primary: false };
		}));

		for (const flaggedRow of accountRows) {
			if (!flaggedIds.includes(String(flaggedRow.id)) || flaggedRow.verified) {
				continue;
			}

			const ownRows = accountRows.filter((accountRow) => {
				return accountRow.user === flaggedRow.user;
			});

			const holdsVerified = ownRows.some((accountRow) => accountRow.verified);

			if (holdsVerified || ownRows[0] !== flaggedRow) {
				throw new InvalidPayloadError({
					reason: `The identity ${JSON.stringify(flaggedRow.id)} is not verified`,
				});
			}
		}

		const otherPrimaryRows = accountRows.filter((accountRow) => {
			return accountRow.primary
				&& flaggedAccounts.includes(accountRow.user)
				&& !flaggedIds.includes(String(accountRow.id));
		});

		if (otherPrimaryRows.length === 0) {
			return;
		}

		// Through the service: a flow on the identities' update sees each row
		// that loses its flag
		await new UserIdentitiesService({
			knex: trx,
			schema: this.schema,
			accountability: null,
		}).updateMany(otherPrimaryRows.map(({ id }) => id), { primary: false });
	}

	override async deleteMany(
		keys: PrimaryKey[],
		opts: MutationOptions = {},
	): Promise<PrimaryKey[]> {
		const writtenKeys = await super.deleteMany(keys, opts);

		// Point 3 A: `$CURRENT_USER` filter contexts read the identities untagged
		await flushResponseCacheAfterCommit(this.knex, this.cache, opts);

		return writtenKeys;
	}

	/**
	 * Point 6 A: an account keeps at least one identity, 101 A its primary
	 * one. Rule 14 A: its rows are locked in the delete's transaction, so of
	 * two deletes of an account's last two identities, the one committing
	 * second is refused.
	 *
	 * @throws InvalidPayloadError naming the account's last or primary identity
	 */
	protected override async validateKeysToDelete(
		keys: PrimaryKey[],
		_opts: MutationOptions,
		trx: Knex,
	): Promise<void> {
		// TODO(#610): SQLite ignores FOR UPDATE, so two concurrent deletes of one
		// account's identities both read the rows before either deletes
		const accountRows: { id: string; user: string; primary: boolean }[]
			= await trx
				.select('id', 'user', 'primary')
				.from(IDENTITIES_COLLECTION)
				.whereIn(
					'user',
					trx.select('user').from(IDENTITIES_COLLECTION)
						.whereIn('id', keys),
				)
				.forUpdate();

		// Postgres matches a uuid key in any case and returns it lower-case
		const deletedIds = keys.map((key) => String(key).toLowerCase());

		const lastRow = accountRows.find((accountRow) => {
			return deletedIds.includes(accountRow.id)
				&& accountRows.every((keptRow) => {
					return keptRow.user !== accountRow.user
						|| deletedIds.includes(keptRow.id);
				});
		});

		if (lastRow !== undefined) {
			throw new InvalidPayloadError({
				reason: `The identity ${JSON.stringify(lastRow.id)} is the account's`
					+ ' last identity',
			});
		}

		const deletedPrimaryRow = accountRows.find((accountRow) => {
			return accountRow.primary && deletedIds.includes(accountRow.id);
		});

		if (deletedPrimaryRow !== undefined) {
			throw new InvalidPayloadError({
				reason: `The identity ${JSON.stringify(deletedPrimaryRow.id)} is the`
					+ ' account\'s primary identity: flag another one primary first',
			});
		}
	}

	/**
	 * Point 6 C: adds an email identity to the account, unverified and not
	 * primary. Point 29.1 A: it mails the address a token verifying it only
	 * when EMAIL_VERIFICATION_ON_IDENTITY_ADD is true. Point 14 B: it takes
	 * no password, `PATCH /users/me` sets one. Point 132 A: the mail links
	 * to `verificationUrl` when given.
	 *
	 * @returns the id of the identity added
	 * @throws InvalidPayloadError on a `verificationUrl` the allow list lacks
	 */
	async addEmailIdentity(
		userId: string,
		emailAddress: string,
		verificationUrl: string | null = null,
	): Promise<string> {
		// 157 A: first, so a session that proves nothing learns no taken address
		await refuseStaleReauthentication(this.knex, this.accountability, [userId]);
		refuseUnlistedVerificationUrl(verificationUrl);
		// Refused before the mail spends the account's login attempts
		refuseInvalidEmails([emailAddress]);
		await this.checkUniqueEmails([{ user: userId, value: emailAddress }]);

		// Point 29.1 A: the add mails the token only when set to
		const mailsVerification = env['EMAIL_VERIFICATION_ON_IDENTITY_ADD'] === true;

		if (mailsVerification) {
			await this.spendVerificationMail(userId);
		}

		const identityId = await transaction(this.knex, async (trx) => {
			const createdId = await systemIdentitiesService({
				knex: trx,
				schema: this.schema,
			}).createOne({
				user: userId,
				kind: EMAIL_IDENTITY_KIND,
				value: emailAddress,
				verified: false,
				primary: false,
			}) as string;

			return createdId;
		});

		// The address is written already: a lost mail is only logged, the
		// student asks the link again
		if (mailsVerification) {
			this.mailIdentityVerification(identityId, emailAddress, verificationUrl)
				.catch(logVerificationMailError);
		}

		return identityId;
	}

	/**
	 * Point 20 A: mails the token verifying one of the account's unverified
	 * email identities. Point 132 A: the mail links to `verificationUrl` when
	 * given, else to `GET /users/identities/verify-email`.
	 *
	 * @throws ForbiddenError when the identity isn't the account's
	 * @throws InvalidPayloadError when it is no email identity, or verified,
	 * or on a `verificationUrl` the allow list lacks
	 * @throws HitRateLimitError past the account's login attempts
	 */
	async requestIdentityVerification(
		userId: string,
		identityId: string,
		verificationUrl: string | null = null,
	): Promise<void> {
		refuseUnlistedVerificationUrl(verificationUrl);

		const userIdentities: Pick<UserIdentity, 'id' | 'kind' | 'value' | 'verified'>[]
			= await this.knex
				.select('id', 'kind', 'value', 'verified')
				.from(IDENTITIES_COLLECTION)
				.where('user', userId);

		refuseForeignIdentity(userIdentities, identityId);

		const mailedIdentity = userIdentities
			.find((userIdentity) => userIdentity.id === identityId)!;

		if (mailedIdentity.kind !== EMAIL_IDENTITY_KIND) {
			throw new InvalidPayloadError({
				reason: `The identity ${JSON.stringify(identityId)} has no address`
					+ ' to verify',
			});
		}

		if (mailedIdentity.verified) {
			throw new InvalidPayloadError({
				reason: `The identity ${JSON.stringify(identityId)} is verified`
					+ ' already',
			});
		}

		await this.spendVerificationMail(userId);

		// Point 151 A: awaited, so the student learns the mail was lost
		await this.mailIdentityVerification(
			identityId,
			mailedIdentity.value,
			verificationUrl,
		).catch((mailError: unknown) => {
			logVerificationMailError(mailError);

			throw new ServiceUnavailableError({
				service: 'email',
				reason: 'Could not send the verification mail',
			});
		});
	}

	/**
	 * Point 20 A: the mailed token comes back, the address it reached is
	 * verified.
	 *
	 * @throws ForbiddenError for another token's scope
	 * @throws InvalidPayloadError when the identity is gone
	 */
	async verifyEmailIdentity(token: string): Promise<void> {
		const { identity: identityId, scope } = verifyJWT(token, getSecret()) as {
			identity: string;
			scope: string;
		};

		if (scope !== 'identity-verification') {
			throw new ForbiddenError({
				reason: 'Not an identity verification token',
			});
		}

		await transaction(this.knex, async (trx) => {
			const mailedIdentity: { id: string } | undefined = await trx
				.select('id')
				.from(IDENTITIES_COLLECTION)
				.where({ id: identityId, kind: EMAIL_IDENTITY_KIND })
				.first();

			if (!mailedIdentity) {
				throw new InvalidPayloadError({ reason: 'Invalid verification code' });
			}

			await systemIdentitiesService({ knex: trx, schema: this.schema })
				.updateOne(identityId, { verified: true });
		});
	}

	private async spendVerificationMail(userId: string): Promise<void> {
		const { auth_login_attempts: allowedAttempts } = await new SettingsService({
			knex: this.knex,
			schema: this.schema,
		}).readSingleton({ fields: ['auth_login_attempts'] });

		// No attempts setting limits no login, so it limits no mail either
		if (allowedAttempts === null || allowedAttempts === undefined) {
			return;
		}

		verificationMailLimiter.points = allowedAttempts;

		try {
			await verificationMailLimiter.consume(userId);
		}
		catch (error) {
			if (error instanceof RateLimiterRes) {
				throw new HitRateLimitError({
					limit: allowedAttempts,
					reset: new Date(Date.now() + error.msBeforeNext),
				});
			}

			throw error;
		}
	}

	private async mailIdentityVerification(
		identityId: string,
		emailAddress: string,
		verificationUrl: string | null,
	): Promise<void> {
		const token = jwt.sign(
			{ identity: identityId, scope: 'identity-verification' },
			getSecret(),
			{
				expiresIn: env['EMAIL_VERIFICATION_TOKEN_TTL'] as StringValue | number,
				issuer: 'directus',
			},
		);

		const mailedUrl = (
			verificationUrl === null
				? new Url(env['PUBLIC_URL'])
					.addPath('users', 'identities', 'verify-email')
				: new Url(verificationUrl)
		)
			.setQuery('token', token)
			.toString();

		await new MailService({
			schema: this.schema,
			knex: this.knex,
			accountability: null,
		})
			.send({
				to: emailAddress,
				subject: 'Verify your email address',
				text: `Verify this address: ${mailedUrl}`,
			});
	}

	/**
	 * Point 6 C: an identity's `primary` is written, never its `value`. The
	 * account's other identity flagged `primary` loses the flag.
	 *
	 * @throws ForbiddenError when the identity isn't the account's
	 * @throws InvalidPayloadError on any key but `primary`, or unflagging the
	 * account's primary identity (101 A)
	 */
	async updateAccountIdentity(
		userId: string,
		identityId: string,
		data: Partial<UserIdentity>,
	): Promise<void> {
		refuseUnpatchableIdentityKeys([data]);

		await transaction(this.knex, async (trx) => {
			const userIdentities = await this.lockAccountIdentity(
				trx,
				userId,
				identityId,
			);

			if (data.primary === undefined) {
				return;
			}

			refusePrimaryUnflag(userIdentities, [{ ...data, id: identityId }]);

			// Rule 17 A: the service unflags the account's other identities
			await systemIdentitiesService({ knex: trx, schema: this.schema })
				.updateOne(identityId, { primary: data.primary });
		});
	}

	/**
	 * Point 4: removes one of the account's identities and the sessions it
	 * opened.
	 *
	 * @throws ForbiddenError when the identity isn't the account's
	 * @throws InvalidPayloadError when it is the account's last or primary
	 * identity (101 A)
	 */
	async removeAccountIdentity(
		userId: string,
		identityId: string,
	): Promise<void> {
		await refuseStaleReauthentication(this.knex, this.accountability, [userId]);

		await transaction(this.knex, async (trx) => {
			await this.lockAccountIdentity(trx, userId, identityId);

			// Point 2 A: the service refuses the account's last identity
			await systemIdentitiesService({ knex: trx, schema: this.schema })
				.deleteOne(identityId);
		});
	}

	/**
	 * Locks the account's identities in the transaction, so two writes of
	 * them run one after the other.
	 *
	 * @throws ForbiddenError when the identity isn't the account's
	 */
	private async lockAccountIdentity(
		trx: Knex,
		userId: string,
		identityId: string,
	): Promise<Pick<UserIdentity, 'id' | 'primary'>[]> {
		// TODO(#610): SQLite ignores FOR UPDATE, so two concurrent writes of one
		// account's identities both read the rows before either writes
		const userIdentities: Pick<UserIdentity, 'id' | 'primary'>[] = await trx
			.select('id', 'primary')
			.from(IDENTITIES_COLLECTION)
			.where('user', userId)
			.forUpdate();

		refuseForeignIdentity(userIdentities, identityId);

		return userIdentities;
	}
}

function refuseForeignIdentity(
	userIdentities: { id: string }[],
	identityId: string,
): void {
	if (!userIdentities.some((userIdentity) => userIdentity.id === identityId)) {
		throw new ForbiddenError({
			reason: `The identity ${JSON.stringify(identityId)} isn't one of the`
				+ ' account\'s',
		});
	}
}

/**
 * Null accountability: an identity write the account's owner asked through
 * its own endpoints, checked there, writes no revision.
 */
export function systemIdentitiesService(context: {
	knex: Knex;
	schema: AbstractServiceOptions['schema'];
}): UserIdentitiesService {
	return new UserIdentitiesService({
		knex: context.knex,
		schema: context.schema,
		accountability: null,
	});
}
